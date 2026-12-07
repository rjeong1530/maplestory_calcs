import { layoutConfig, matches, normalizeLayoutText, cleanTooltipHeading } from './layoutConfig.js'
import { groupRows, sectionColumns, unionBoxes, validBox, textGroup } from './layoutGeometry.js'

const fieldResult = candidates => ({ status: candidates.length === 0 ? 'missing' : candidates.length === 1 ? 'candidate' : 'ambiguous', candidates })

// Pure layout evidence only. No catalog matching, star counting, roll parsing or writes.
export function detectTooltipLayout(result, overrides = {}) {
  const config = layoutConfig(overrides)
  if (!Array.isArray(result?.words) || result.words.length > config.maxWords) {
    throw new TypeError('Provide a bounded OCR word result.')
  }
  const words = result.words.filter(word => typeof word?.text === 'string' && word.text.trim() && validBox(word.bbox))
    .map(word => ({ text: word.text.trim(), bbox: { ...word.bbox },
      confidence: Number.isFinite(word.confidence) && word.confidence >= 0 && word.confidence <= 100 ? word.confidence : null }))
  const rows = groupRows(words, config).filter(row => !/^[|]$/.test(row.text)).map(row => {
    // Isolated right-border strokes form their own distant cell; don't let them
    // create a third flame column or a fourth potential line.
    if (row.cells.length < 2 || !/^[|iI]$/.test(row.cells.at(-1).text)) return row
    const cells = row.cells.slice(0, -1)
    return { ...textGroup(cells.flatMap(cell => cell.words)), cells }
  })
  const bounds = overrides.bounds ?? unionBoxes(words)
  if (bounds !== null && !validBox(bounds)) throw new TypeError('Invalid tooltip bounds.')
  if (bounds && words.some(word => word.bbox.x0 < bounds.x0 || word.bbox.y0 < bounds.y0
    || word.bbox.x1 > bounds.x1 || word.bbox.y1 > bounds.y1)) throw new TypeError('OCR boxes lie outside tooltip bounds.')
  const diagnostics = []
  if (words.length !== result.words.length) diagnostics.push('invalid-word-boxes')
  if (!words.length) diagnostics.push('no-positioned-text')
  const anchors = []
  for (let index = 0; index < rows.length; index++) {
    const text = cleanTooltipHeading(rows[index].text)
    const rule = config.headers.find(header => matches(header.pattern, text))
    if (rule) anchors.push({ index, rule, row: rows[index] })
  }
  const sections = anchors.map((anchor, i) => {
    const body = rows.slice(anchor.index + 1, anchors[i + 1]?.index ?? rows.length)
    const unsupportedTier = anchor.rule.kind === 'mainPotential' && /\b(?:rare|epic|unique)\b/i.test(anchor.row.text)
    const supported = anchor.rule.supported && !unsupportedTier && !/can['’]?t enhance/i.test(anchor.row.text)
    const bbox = unionBoxes([anchor.row, ...body])
    const region = { x0: bounds.x0, x1: bounds.x1, y0: anchor.row.bbox.y0,
      y1: anchors[i + 1]?.row.bbox.y0 ?? bounds.y1 }
    const duplicate = anchors.filter(other => other.rule.kind === anchor.rule.kind).length > 1
    return { kind: anchor.rule.kind, supported, header: anchor.row, rows: body, bbox, region,
      status: duplicate ? 'ambiguous' : body.length ? 'detected' : 'empty',
      reason: unsupportedTier ? 'unsupported-potential-tier' : supported ? null : 'unsupported-section',
      layout: anchor.rule.kind === 'bonusStats' ? sectionColumns(body, config) : null }
  })
  // Identity evidence belongs above enhancement sections, never inside Bonus Potential.
  const identityRows = rows.slice(0, anchors[0]?.index ?? rows.length)
  const fields = Object.fromEntries(Object.keys(config.fields).map(key => [key, []]))
  const nameCandidates = []
  let sawMetadata = false
  for (const row of identityRows) {
    let labeled = false
    for (const cell of row.cells) for (const [key, pattern] of Object.entries(config.fields)) {
      if (matches(pattern, cleanTooltipHeading(cell.text))) { fields[key].push({ ...cell, text: cleanTooltipHeading(cell.text) }); labeled = true }
    }
    if (labeled) {
      if (row.cells.some(cell => ['requiredJob', 'level', 'type'].some(key => matches(config.fields[key], cleanTooltipHeading(cell.text))))) sawMetadata = true
    } else if (!sawMetadata && !matches(config.nonName, normalizeLayoutText(row.text))) nameCandidates.push(row)
  }
  const identity = { name: fieldResult(nameCandidates), ...Object.fromEntries(Object.entries(fields).map(([key, cells]) => [key, fieldResult(cells)])) }
  // Without word boxes, expose text only as unlocated evidence; never fabricate crop coordinates.
  const unlocated = !words.length && typeof result.text === 'string' ? result.text.split(/\r?\n/).filter(Boolean) : []
  return { version: 1, bbox: unionBoxes(rows), rows, identity, sections, unlocated, diagnostics }
}

// Recommendations only: missing optional sections do not trigger blind retries.
// Regions remain in the input OCR coordinate system; transform them before Canvas cropping.
export function targetedLayoutRequests(layout, overrides = {}) {
  const config = layoutConfig(overrides)
  const requests = []
  for (const section of layout.sections) {
    if (!section.supported || section.status === 'ambiguous') continue
    const low = [section.header, ...section.rows].some(row => row.confidence === null || row.confidence < config.minimumConfidence)
    if (section.status === 'empty' || low || section.layout?.mode === 'unresolved') {
      requests.push({ kind: section.kind, bbox: section.region,
        reason: section.status === 'empty' ? 'empty-section' : low ? 'low-confidence' : 'unresolved-columns' })
    }
  }
  for (const [kind, field] of Object.entries(layout.identity)) {
    if (field.status !== 'candidate') continue
    const candidate = field.candidates[0]
    if (candidate.confidence === null || candidate.confidence < config.minimumConfidence) {
      requests.push({ kind, bbox: candidate.bbox, reason: 'low-confidence' })
    }
  }
  return requests.slice(0, config.maxTargetedPasses)
}

// Full-tooltip recognition always comes first. Targeted passes are explicit,
// sequential and advisory: uncertain results never overwrite full-pass evidence.
export async function recognizeTooltipLayout(canvas, { recognize, retryRegion, config, signal, onProgress } = {}) {
  if (signal?.aborted) throw new DOMException('OCR cancelled.', 'AbortError')
  const result = await recognize(canvas, { signal, onProgress })
  if (signal?.aborted) throw new DOMException('OCR cancelled.', 'AbortError')
  const layout = detectTooltipLayout(result, { ...config, bounds: { x0: 0, y0: 0, x1: canvas.width, y1: canvas.height } })
  const requests = targetedLayoutRequests(layout, config)
  const targeted = []
  if (retryRegion) for (const request of requests) {
    if (signal?.aborted) throw new DOMException('OCR cancelled.', 'AbortError')
    const evidence = await retryRegion(request, { signal, onProgress })
    if (signal?.aborted) throw new DOMException('OCR cancelled.', 'AbortError')
    targeted.push({ request, evidence })
  }
  return { layout, requests, targeted }
}
