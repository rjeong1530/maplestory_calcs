import test from 'node:test'
import assert from 'node:assert/strict'
import { batchFlameTotals } from '../src/ocr/batchReview.js'
import options from './fixtures/flameItemOptions.json' with { type: 'json' }

test('batch totals combine shared stats from dual-stat lines using canonical item options', () => {
  const field = { status: 'accepted', value: [
    { option: 'STR+INT', stage: 5 }, { option: 'STR+DEX', stage: 4 },
    { option: 'STR', stage: 6 }, { option: 'ALL_STAT_PCT', stage: 6 },
  ] }
  assert.equal(batchFlameTotals(field, options.armor.data), '+120 STR, +24 DEX, +30 INT, +6% All stats')
  assert.equal(batchFlameTotals({ ...field, value: [...field.value].reverse() }, options.armor.data), batchFlameTotals(field, options.armor.data))
  assert.equal(batchFlameTotals({ status: 'accepted', value: [{ option: 'LEVEL_REDUCTION', stage: 4 }] }, options.armor.data), '-20 Level reduction')
})

test('totals never invent unsupported, unresolved or missing option values', () => {
  const field = { status: 'partial', value: [{ option: 'STR', stage: 4 }] }
  assert.equal(batchFlameTotals(field, options.armor.data), '+44 STR')
  for (const status of ['unsupported', 'invalid', 'unresolved']) assert.equal(batchFlameTotals({ ...field, status }, options.armor.data), null)
  assert.equal(batchFlameTotals(field, undefined), null)
  assert.equal(batchFlameTotals(field, { flame_values: [] }), null)
  assert.equal(batchFlameTotals({ ...field, value: [] }, options.armor.data), null)
})
