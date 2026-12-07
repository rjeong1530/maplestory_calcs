import { cropRegion } from './preprocess.js'
import { validBox } from './layoutGeometry.js'
import { cleanTooltipHeading } from './layoutConfig.js'
import { parsePotentialLine } from './potentialExtraction.js'
import { parseFlameCell } from './flameExtraction.js'

export function mapRecognitionToOriginal(result, plan) {
  if (!Array.isArray(result?.words) || result.words.length > 5000) throw new Error('Invalid OCR word result.')
  if (![plan.scaleX, plan.scaleY].every(value => Number.isFinite(value) && value > 0)) throw new Error('Invalid OCR scale.')
  return { ...result, words: result.words.map(word => {
    if (!validBox(word.bbox) || word.bbox.x1 > plan.width || word.bbox.y1 > plan.height) throw new Error('OCR bounds exceed processed image.')
    return { ...word, bbox: { x0: plan.source.x + word.bbox.x0 / plan.scaleX,
      x1: plan.source.x + word.bbox.x1 / plan.scaleX, y0: plan.source.y + word.bbox.y0 / plan.scaleY,
      y1: plan.source.y + word.bbox.y1 / plan.scaleY } }
  }) }
}

export function retryCrop(box, dimensions, bounds) {
  if (!validBox(box)) throw new Error('Invalid retry region.')
  const x = Math.max(Math.floor(box.x0), bounds.x)
  const y = Math.max(Math.floor(box.y0), bounds.y)
  const x1 = Math.min(Math.ceil(box.x1), bounds.x + bounds.width)
  const y1 = Math.min(Math.ceil(box.y1), bounds.y + bounds.height)
  return cropRegion(dimensions.width, dimensions.height, { x, y, width: x1 - x, height: y1 - y })
}

const signature = rows => rows.map(row => cleanTooltipHeading(row.text).toLowerCase().replace(/\s+/g, ' ').trim()).join('\n')

function semanticRows(section) {
  if (section.kind === 'mainPotential') return section.rows.map(row => {
    const parsed = parsePotentialLine(row.text)
    return parsed.status === 'parsed' ? JSON.stringify([parsed.effect, parsed.value]) : null
  })
  if (section.kind === 'bonusStats') {
    const cells = section.layout?.mode === 'two-column' ? section.layout.columns.flat() : section.rows
    return cells.map(row => {
      const parsed = parseFlameCell(row)
      return parsed.status === 'parsed' ? JSON.stringify([parsed.option, parsed.stage, parsed.displayed]) : null
    }).sort()
  }
  return []
}
export function reconcileLayoutRetry(layout, retry, request) {
  const next = structuredClone(layout)
  if (Object.hasOwn(next.identity, request.kind)) {
    const before = next.identity[request.kind], after = retry.identity[request.kind]
    if (after?.status !== 'candidate') return { layout: next, decision: 'unresolved' }
    return { layout: next, decision: signature(before.candidates) === signature(after.candidates) ? 'agreed' : 'conflict' }
  }
  const before = next.sections.filter(section => section.kind === request.kind)
  const after = retry.sections.filter(section => section.kind === request.kind)
  if (before.length !== 1 || after.length !== 1 || !after[0].supported) {
    return { layout: next, decision: after.length && !after[0].supported ? 'conflict' : 'unresolved' }
  }
  if (signature([before[0].header]) !== signature([after[0].header])) return { layout: next, decision: 'conflict' }
  if (!before[0].rows.length && after[0].rows.length) {
    next.sections[next.sections.indexOf(before[0])] = after[0]
    return { layout: next, decision: 'supplemented-empty' }
  }
  const original = semanticRows(before[0]), repeated = semanticRows(after[0])
  if (request.kind === 'bonusStats' && original.length === repeated.length && original.every(Boolean) && repeated.every(Boolean)) {
    const agree = original.every((value, i) => {
      const [option, stage, displayed] = JSON.parse(value), [otherOption, otherStage, otherDisplayed] = JSON.parse(repeated[i])
      return option === otherOption && (stage === null || otherStage === null || stage === otherStage)
        && JSON.stringify(displayed) === JSON.stringify(otherDisplayed)
    })
    if (agree) return { layout: next, decision: 'agreed' }
  }
  if (original.length && original.every(Boolean)) {
    // A crop that loses a line or produces unreadable syntax isn't contradictory
    // numeric evidence. Keep the full pass; never erase it merely for formatting.
    if (repeated.length !== original.length || repeated.some(value => !value)) return { layout: next, decision: 'unresolved' }
    if (JSON.stringify(original) === JSON.stringify(repeated)) return { layout: next, decision: 'agreed' }
  }
  return { layout: next, decision: signature(before[0].rows) === signature(after[0].rows) ? 'agreed' : 'conflict' }
}
