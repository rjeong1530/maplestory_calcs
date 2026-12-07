import { supportsStarForce } from '../../../src/data/starforce.js'
import { FLAME_SLOTS, potentialEquipmentType } from '../../../src/data/flameEquipment.js'

const canonicalFlames = rows => (rows ?? []).map(({ option, stage }) => [option, Number(stage)]).sort((a, b) => a[0].localeCompare(b[0]))
const canonicalPotential = rows => (rows ?? []).map(({ effect, value }) => [effect, Number(value)])
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export function compareRecognition(actual, expected, fixture) {
  const supported = { equipment: true, starForce: supportsStarForce(expected, fixture.slot), flames: FLAME_SLOTS.has(expected.slot), potential: Boolean(potentialEquipmentType(fixture.slot, expected)) }
  const targets = { equipment: { id: expected.id, slot: fixture.slot }, starForce: expected.currentStarForce,
    flames: canonicalFlames(expected.currentFlames), potential: canonicalPotential(expected.currentPotential) }
  const comparison = {}
  for (const [key, target] of Object.entries(targets)) {
    const field = actual.fields[key]
    const value = key === 'flames' ? canonicalFlames(field.value) : key === 'potential' ? canonicalPotential(field.value) : field.value
    comparison[key] = ['accepted', 'resolved'].includes(field.status)
      ? equal(value, target) ? 'exact' : 'incorrect-accepted'
      : /unsupported|unavailable/.test(field.reason ?? '') || field.status === 'unsupported' ? 'unsupported'
        : /missing|empty/.test(field.reason ?? '') || field.status === 'missing' ? 'missing' : 'unresolved'
  }
  const flamePairs = canonicalFlames(actual.fields.flames.value)
  const potential = canonicalPotential(actual.fields.potential.value)
  const sourceDiscrepancies = (fixture.discrepancies ?? []).filter(({ field, screenshot }) => {
    const canonical = field === 'flames' ? canonicalFlames : canonicalPotential
    return comparison[field] === 'incorrect-accepted' && equal(canonical(actual.fields[field].value), canonical(screenshot))
  }).map(row => row.field)
  return { comparison, supported, sourceDiscrepancies, discrepancies: fixture.discrepancies,
    flameOptions: (expected.currentFlames ?? []).filter(row => flamePairs.some(([option]) => option === row.option)).length,
    flamePairs: canonicalFlames(expected.currentFlames).filter(row => flamePairs.some(other => equal(row, other))).length,
    flameTotal: expected.currentFlames?.length ?? 0,
    potentialLines: canonicalPotential(expected.currentPotential).filter((row, i) => equal(row, potential[i])).length,
    potentialTotal: expected.currentPotential?.length ?? 0 }
}

export function summarizeRecognition(results) {
  const fields = Object.fromEntries(['equipment', 'starForce', 'flames', 'potential'].map(key => [key,
    Object.fromEntries(['exact', 'incorrect-accepted', 'unresolved', 'unsupported', 'missing'].map(status => [status, results.filter(row => row.comparison[key] === status).length]))]))
  const sum = key => results.reduce((total, row) => total + row[key], 0)
  const applicable = row => Object.keys(row.supported).filter(key => row.supported[key])
  const incorrect = results.reduce((n, row) => n + Object.keys(row.comparison).filter(key => row.comparison[key] === 'incorrect-accepted' && !row.sourceDiscrepancies.includes(key)).length, 0)
  const manual = results.filter(row => applicable(row).some(key => !['exact', 'incorrect-accepted'].includes(row.comparison[key]) || (row.comparison[key] === 'incorrect-accepted' && !row.sourceDiscrepancies.includes(key)))).length
  return { count: results.length, fields, complete: results.filter(row => Object.values(row.comparison).every(status => status === 'exact')).length,
    supportedTotals: Object.fromEntries(Object.keys(fields).map(key => [key, results.filter(row => row.supported[key]).length])),
    completeSupportedAgainstExport: results.filter(row => applicable(row).every(key => row.comparison[key] === 'exact')).length,
    verifiedSourceDiscrepancyFields: results.reduce((n, row) => n + row.sourceDiscrepancies.length, 0),
    incorrectAcceptedFieldsExcludingVerifiedDiscrepancies: incorrect,
    manualCorrectionEquipmentExcludingVerifiedDiscrepancies: manual,
    manualCorrectionRate: manual / results.length,
    manualReviewEquipment: results.filter(row => Object.values(row.comparison).some(status => status !== 'exact')).length,
    flameOptions: sum('flameOptions'), flamePairs: sum('flamePairs'), flameTotal: sum('flameTotal'), potentialLines: sum('potentialLines'), potentialTotal: sum('potentialTotal'),
    meanLatencyMs: results.reduce((n, row) => n + row.actual.elapsedMs, 0) / results.length,
    retries: results.reduce((n, row) => n + row.actual.retries.length, 0),
    imagesWithRetry: results.filter(row => row.actual.retries.length).length }
}
