import { createOcrSession } from './session.js'
import { cropRegion } from './preprocess.js'
import { detectTooltipLayout, targetedLayoutRequests } from './tooltipLayout.js'
import { identifyEquipmentFromLayout } from './equipmentIdentification.js'
import { extractStarForceFromLayout } from './starforceExtraction.js'
import { extractFlamesFromLayout } from './flameExtraction.js'
import { extractPotentialFromLayout } from './potentialExtraction.js'
import { CLASS_STATS } from '../data/classStats.js'
import { FLAME_SLOTS, potentialEquipmentType } from '../data/flameEquipment.js'
import { enhancementSupport } from '../data/enhancementSupport.js'
import { mapRecognitionToOriginal, retryCrop, reconcileLayoutRetry } from './recognitionCoordinates.js'
import { createRecognitionOptions } from './recognitionOptions.js'

const abortError = message => new DOMException(message ?? 'Recognition cancelled.', 'AbortError')
const sectionRows = (layout, kind) => layout.sections.filter(section => section.kind === kind).flatMap(section => [section.header, ...section.rows])
const confidence = rows => rows.length && rows.every(row => Number.isFinite(row.confidence)) ? Math.min(...rows.map(row => row.confidence)) : null
const identityKinds = ['name', 'level', 'requiredJob', 'type']

function correctedLayout(record, edits) {
  const allowed = ['identity', 'slot', 'selectionId', 'starForce', 'flames', 'potential']
  if (!edits || Object.keys(edits).some(key => !allowed.includes(key))) throw new TypeError('Unsupported correction field.')
  const layout = structuredClone(record.layout), conflicts = new Set(record.conflicts)
  const manual = new Set(record.manual), context = { ...record.context }
  const row = text => {
    if (typeof text !== 'string' || text.length > 300) throw new TypeError('Corrections must be bounded text.')
    return { text, confidence: null, bbox: layout.bbox ?? record.bounds, words: [], cells: [] }
  }
  if (edits.identity) {
    if (Object.keys(edits.identity).some(key => !identityKinds.includes(key))) throw new TypeError('Unsupported identity field.')
    for (const [kind, text] of Object.entries(edits.identity)) {
      layout.identity[kind] = text === null ? { status: 'missing', candidates: [] } : { status: 'candidate', candidates: [row(text)] }
      conflicts.delete(kind); manual.add('equipment')
    }
  }
  for (const key of ['slot', 'selectionId']) if (Object.hasOwn(edits, key)) { context[key] = edits[key]; manual.add('equipment') }
  if (Object.hasOwn(edits, 'starForce')) {
    layout.identity.starForce = { status: 'candidate', candidates: [row(edits.starForce)] }
    conflicts.delete('starForce'); manual.add('starForce')
  }
  function replaceSection(kind, texts, header, limit) {
    if (!Array.isArray(texts) || texts.length > limit) throw new TypeError('Too many correction lines.')
    const rows = texts.map(row)
    const section = { kind, supported: true, status: rows.length ? 'detected' : 'empty', header: row(header), rows,
      bbox: layout.bbox, region: layout.bbox, layout: { mode: 'single-column' } }
    layout.sections = [...layout.sections.filter(existing => existing.kind !== kind), section]
    conflicts.delete(kind)
  }
  if (Object.hasOwn(edits, 'flames')) { replaceSection('bonusStats', edits.flames, 'Expanded Bonus Stats', 4); manual.add('flames') }
  if (Object.hasOwn(edits, 'potential')) {
    if (!edits.potential || !['legendary', 'unique', 'epic', 'rare'].includes(edits.potential.rank)) throw new TypeError('Specify a supported rank label for review.')
    replaceSection('mainPotential', edits.potential.lines, `Potential (${edits.potential.rank})`, 3)
    // Explicit rank correction supersedes the old rank banner for validation only.
    // Original evidence remains in record.original and is included in the candidate.
    layout.rows = layout.rows.filter(existing => !/^\(?\s*(legendary|unique|epic|rare) item\s*\)?$/i.test(existing.text))
    manual.add('potential')
  }
  return { ...record, layout, conflicts: [...conflicts], manual: [...manual], context }
}

export function createRecognitionPipeline({ createOcr = createOcrSession, request, sharedOptions } = {}) {
  const optionCache = sharedOptions ?? createRecognitionOptions(request)
  let context = null, contextRevision = 0, generation = 0, active = null, ocr = null, closed = false
  let records = new WeakMap()
  function cancel(reason = abortError()) { active?.abort(reason); ocr?.cancel(); generation++ }
  function setContext(next) {
    if (closed) throw abortError('Recognition pipeline is closed.')
    const changed = !context || ['source', 'equipmentClass', 'slot', 'itemId'].some(key => context[key] !== next[key])
      || context.sourceRevision !== next.source?.revision
    if (changed) {
      cancel(); generation++; contextRevision++
      context = { source: next.source, sourceRevision: next.source?.revision, equipmentClass: next.equipmentClass, slot: next.slot, itemId: next.itemId }
    }
  }
  function assertCurrent(record) {
    if (closed || !context || record.contextRevision !== contextRevision || record.generation !== generation
      || context.source.closed || context.source.revision !== context.sourceRevision) throw abortError('Recognition result is stale.')
  }
  async function operation(record, { signal, timeoutMs = 120_000 } = {}, work) {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) throw new RangeError('Pipeline timeout must be 1–300000 milliseconds.')
    assertCurrent(record)
    // Preserve the idle worker across review and repeated explicit recognition.
    if (active) cancel()
    const controller = new AbortController()
    active = controller
    record = { ...record, generation: ++generation }
    const combined = AbortSignal.any([controller.signal, context.source.signal, ...(signal ? [signal] : [])])
    const stop = () => ocr?.cancel()
    combined.addEventListener('abort', stop, { once: true })
    const timer = setTimeout(() => controller.abort(new DOMException('Recognition pipeline timed out.', 'TimeoutError')), timeoutMs)
    const check = () => { if (combined.aborted) throw combined.reason; assertCurrent(record) }
    const wait = async promise => {
      check()
      let listener
      const interrupted = new Promise((_, reject) => {
        listener = () => reject(combined.reason)
        combined.addEventListener('abort', listener, { once: true })
      })
      try { const value = await Promise.race([promise, interrupted]); check(); return value }
      finally { combined.removeEventListener('abort', listener) }
    }
    try { check(); return await wait(work(record, combined, wait, check)) }
    finally {
      clearTimeout(timer); combined.removeEventListener('abort', stop)
      if (active === controller) active = null
    }
  }

  async function evaluate(record, signal, wait, { acceptPartialFlames = false, seeds, reviewOptions = false, validationFields = ['flames', 'potential'] } = {}) {
    const { layout } = record
    let identification = identifyEquipmentFromLayout(layout, record.context)
    if (record.conflicts.some(kind => identityKinds.includes(kind))) identification = { ...identification, status: 'manual-selection', reason: 'targeted-evidence-conflict', equipment: null }
    const equipment = identification.equipment
    const offenseStat = CLASS_STATS[record.context.equipmentClass]?.offense
    let starForce = extractStarForceFromLayout(layout, equipment)
    let flames = extractFlamesFromLayout(layout, equipment)
    let potential = extractPotentialFromLayout(layout, equipment)
    let options = { errors: {} }
    if (equipment) {
      // Preliminary extraction avoids requests for missing/unsupported sections and ranks.
      flames = extractFlamesFromLayout(layout, equipment, { offenseStat })
      options = await wait(optionCache.load(equipment, { offenseStat, signal, seeds,
        flame: validationFields.includes('flames') && ((reviewOptions && FLAME_SLOTS.has(equipment.item.slot)) || flames.reason === 'missing-or-stale-item-options') && (reviewOptions || !record.conflicts.includes('bonusStats')),
        potential: validationFields.includes('potential') && ((reviewOptions && potentialEquipmentType(equipment.slot, equipment.item)) || potential.reason === 'missing-or-stale-item-options') && (reviewOptions || !record.conflicts.includes('mainPotential')) }))
      flames = extractFlamesFromLayout(layout, equipment, { offenseStat, options: options.flame, acceptPartial: acceptPartialFlames })
      potential = extractPotentialFromLayout(layout, equipment, { options: options.potential })
    }
    const block = (field, kind, apiError) => record.conflicts.includes(kind) || apiError
      ? { ...field, status: 'invalid', reason: apiError ?? 'targeted-evidence-conflict', updates: {} } : field
    starForce = block(starForce, 'starForce')
    flames = block(flames, 'bonusStats', options.errors.flame)
    potential = block(potential, 'mainPotential', options.errors.potential)
    const supported = enhancementSupport(equipment?.item, equipment?.slot)
    const applicable = (name, details) => supported[name] ? details : {
      ...details, status: 'unsupported', reason: 'enhancement-not-applicable', updates: {},
    }
    starForce = applicable('starForce', starForce)
    flames = applicable('flames', flames)
    potential = applicable('potential', potential)
    const field = (name, details, value, evidence, originalEvidence) => ({ status: details.status, reason: details.reason ?? null,
      value, confidence: record.manual.includes(name) ? null : confidence(evidence),
      evidence: { source: record.manual.includes(name) ? 'manual' : 'ocr', rows: evidence, originalRows: originalEvidence }, details })
    const identityEvidence = value => identityKinds.flatMap(kind => value.identity[kind].candidates)
    const fields = {
      equipment: field('equipment', identification, equipment, identityEvidence(layout), identityEvidence(record.original)),
      starForce: field('starForce', starForce, starForce.current ?? null, layout.identity.starForce.candidates, record.original.identity.starForce.candidates),
      flames: field('flames', flames, flames.flames, sectionRows(layout, 'bonusStats'), sectionRows(record.original, 'bonusStats')),
      potential: field('potential', potential, potential.potential, sectionRows(layout, 'mainPotential'), sectionRows(record.original, 'mainPotential')),
    }
    const updates = equipment ? { ...starForce.updates, ...flames.updates, ...potential.updates } : {}
    record.options = options
    const candidate = structuredClone({ status: identification.status === 'rejected' ? 'rejected' : !equipment ? 'needs-review'
      : [starForce, flames, potential].every(value => value.status === 'accepted' || value.reason === 'enhancement-not-applicable') ? 'ready' : 'partial',
    fields, updates, retries: record.retries, confidenceMeaning: 'OCR indicator only; not a correctness probability.' })
    records.set(candidate, record)
    return candidate
  }

  const pipeline = {
    setContext, cancel,
    getOptions(candidate) {
      const record = records.get(candidate)
      if (!record) throw abortError('Unknown recognition candidate.')
      assertCurrent(record)
      return structuredClone(record.options)
    },
    close() { if (closed) return; cancel(); ocr?.close(); if (!sharedOptions) optionCache.clear(); records = new WeakMap(); closed = true; generation++ },
    async recognize(input, { preprocessing = {}, retryPreprocessing = {}, layoutConfig = {}, maxRetries = 2, onProgress, ...options } = {}) {
      if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 2) throw new RangeError('At most two targeted passes are allowed.')
      if ((preprocessing.columns ?? 1) !== 1 || (retryPreprocessing.columns ?? 1) !== 1) throw new Error('Recognition passes must cover their whole region.')
      setContext(input)
      const source = context.source
      if (!source?.dimensions || source.closed) throw new Error('Load a screenshot first.')
      const initial = { generation, contextRevision, context: { equipmentClass: context.equipmentClass, slot: context.slot }, manual: [], conflicts: [], retries: [] }
      return operation(initial, options, async (record, signal, wait, check) => {
        ocr ??= createOcr()
        const fullRegion = cropRegion(source.dimensions.width, source.dimensions.height, preprocessing.region)
        record.bounds = { x0: fullRegion.x, y0: fullRegion.y, x1: fullRegion.x + fullRegion.width, y1: fullRegion.y + fullRegion.height }
        async function pass(region, settings) {
          let recognized
          // Deliberately await the ENTIRE consumer before starting another process call.
          await wait(source.process({ ...settings, region, columns: 1 }, async (canvas, plan) => {
            const output = await wait(ocr.recognize(canvas, { signal, onProgress, timeoutMs: options.timeoutMs ?? 120_000 }))
            recognized = mapRecognitionToOriginal(output, plan)
          }))
          check()
          return detectTooltipLayout(recognized, { ...layoutConfig, bounds: {
            x0: region.x, y0: region.y, x1: region.x + region.width, y1: region.y + region.height,
          } })
        }
        record.layout = await pass(fullRegion, preprocessing)
        record.original = structuredClone(record.layout)
        const requests = targetedLayoutRequests(record.layout, { ...layoutConfig, maxTargetedPasses: maxRetries })
        for (const requested of requests) {
          check()
          // Preserve glyph ascenders/descenders at crop edges. Padding follows
          // observed text height, not fixture coordinates, and stays in the crop.
          const heights = record.layout.rows.map(row => row.bbox.y1 - row.bbox.y0).sort((a, b) => a - b)
          const padding = (heights[Math.floor(heights.length / 2)] ?? 0) * 0.5
          const region = retryCrop({ x0: Math.max(fullRegion.x, requested.bbox.x0 - padding),
            y0: Math.max(fullRegion.y, requested.bbox.y0 - padding),
            x1: Math.min(fullRegion.x + fullRegion.width, requested.bbox.x1 + padding),
            y1: Math.min(fullRegion.y + fullRegion.height, requested.bbox.y1 + padding) }, source.dimensions, fullRegion)
          let retry
          try { retry = await pass(region, { ...preprocessing, ...retryPreprocessing }) }
          catch {
            check()
            record.retries.push({ request: requested, region, decision: 'failed', reason: 'ocr-retry-failed' })
            continue
          }
          const reconciled = reconcileLayoutRetry(record.layout, retry, requested)
          record.layout = reconciled.layout
          if (reconciled.decision === 'conflict') record.conflicts.push(requested.kind)
          record.retries.push({ request: requested, region, decision: reconciled.decision, evidence: retry })
        }
        return evaluate(record, signal, wait, options)
      })
    },
    async revalidate(candidate, corrections = {}, options = {}) {
      const previous = records.get(candidate)
      if (!previous) throw abortError('Unknown or expired recognition candidate.')
      assertCurrent(previous)
      const record = correctedLayout(previous, corrections)
      return operation(record, options, (current, signal, wait) => evaluate(current, signal, wait, options))
    },
    async accept(candidate, { fields = ['starForce', 'flames', 'potential'], ...options } = {}) {
      if (!Array.isArray(fields) || fields.some(field => !['starForce', 'flames', 'potential'].includes(field))) throw new TypeError('Unsupported import field.')
      // Never trust editable candidate.values/updates or previously validated cached UI state.
      const validated = await pipeline.revalidate(candidate, {}, { ...options, validationFields: fields })
      const equipment = validated.fields.equipment.value
      if (!equipment) throw new Error(validated.fields.equipment.reason ?? 'Resolve the equipment before accepting.')
      const updates = {}, omitted = {}
      for (const key of fields) {
        const field = validated.fields[key]
        if (field.details.updates && Object.keys(field.details.updates).length) Object.assign(updates, field.details.updates)
        else omitted[key] = field.reason ?? field.status
      }
      return { equipment, updates, omitted, candidate: validated }
    },
  }
  return pipeline
}
