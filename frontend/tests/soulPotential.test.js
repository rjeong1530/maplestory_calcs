import test from 'node:test'
import assert from 'node:assert/strict'
import config from '../../backend/data/soul_kms.json' with { type: 'json' }
import { optionLabel, lineChoices, reconcileLines, tierUpPayload, rollingPayload } from '../src/data/soulPotential.js'
import { PAGE_PATHS, pageForPath } from '../src/data/routes.js'
import { PAGE_CONTENT } from '../src/data/pageContent.js'

const catalog = { region: 'KMS', ranks: Object.keys(config.potential), tiers: config.potential,
  amplification_levels: [1, 2, 3, 4], options: config.options,
  total_effects: ['ATT_PCT', 'MAGIC_ATT_PCT', 'BOSS_DAMAGE_PCT', 'IED_PCT', 'STR_PCT', 'ALL_STATS_PCT'],
  line_pools: Object.fromEntries(Object.entries(config.potential).map(([rank, tier]) => [rank,
    Object.values(tier.lines).map(line => Object.keys(line.option_probabilities_percent).map(option_id => ({ option_id,
      source_rank: config.options[option_id].source_rank, prime: config.options[option_id].source_rank === rank }))) ])),
}
const rolling = { rank: 'legendary', level: '4', order: 'ordered', lines: ['legendary:ATT_PCT', '', ''],
  totals: [{ id: 1, effect: 'ATT_PCT', target: '8' }, { id: 2, effect: 'BOSS_DAMAGE_PCT', target: '8' }],
  useCurrent: false, currentLines: ['', '', ''] }

test('Soul Potential has a distinct public route and KMS metadata', () => {
  assert.equal(pageForPath(PAGE_PATHS.soulpotential), 'soulpotential')
  assert.notEqual(PAGE_PATHS.soulpotential, PAGE_PATHS.potential)
  assert.match(PAGE_CONTENT.soulpotential.description, /KMS/)
})
test('tier-up payload uses catalog pity limits and preserves Miracle Time', () => {
  const payload = tierUpPayload({ current: 'unique', target: 'legendary', pity: '451', miracle: true }, catalog, '65000000')
  assert.deepEqual(payload, { region: 'KMS', current_rank: 'unique', target_rank: 'legendary', pity_count: 451, miracle_time: true, budget: 65000000 })
  for (const fields of [{ current: 'unique', target: 'legendary', pity: '452', miracle: false },
    { current: 'legendary', target: 'rare', pity: '0', miracle: false },
    { current: 'rare', target: 'rare', pity: '1', miracle: false }]) assert.throws(() => tierUpPayload(fields, catalog, '0'))
})
test('option values scale using backend catalog values, without changing identities', () => {
  const id = 'legendary:ATT_PCT'
  assert.equal(optionLabel(catalog.options[id], 1), 'Attack +2%')
  assert.equal(optionLabel(catalog.options[id], 4), 'Attack +8%')
  assert.equal(optionLabel(catalog.options['epic:HP_RECOVERY_ON_ATTACK'], 1), optionLabel(catalog.options['epic:HP_RECOVERY_ON_ATTACK'], 4))
  assert.match(optionLabel(catalog.options['epic:HP_RECOVERY_ON_ATTACK'], 1), /3% on attack/)
  assert.equal(reconcileLines([id, '', ''], catalog, 'legendary')[0], id)
})
test('equal-value prime and non-prime options remain distinct', () => {
  const options = lineChoices(catalog, 'rare', 'ordered', 1)
  const normal = options.find(option => option.option_id === 'normal:SPEED')
  const rare = options.find(option => option.option_id === 'rare:SPEED')
  assert.equal(optionLabel(catalog.options[normal.option_id], 1), optionLabel(catalog.options[rare.option_id], 1))
  assert.equal(normal.prime, false)
  assert.equal(rare.prime, true)
})
test('ordered position restrictions and unordered identity unions are distinct', () => {
  assert.equal(lineChoices(catalog, 'legendary', 'ordered', 0).some(option => option.source_rank === 'unique'), false)
  assert.equal(lineChoices(catalog, 'legendary', 'unordered', 0).some(option => option.source_rank === 'unique'), true)
  assert.deepEqual(reconcileLines(['unique:ATT_PCT', '', ''], catalog, 'legendary'), ['', '', ''])
  assert.deepEqual(reconcileLines(['legendary:ATT_PCT', '', ''], catalog, 'rare'), ['', '', ''])
})
test('mixed totals and exact IDs are sent together without frontend probability formulas', () => {
  const payload = rollingPayload(rolling, catalog, '10000000000')
  assert.deepEqual(payload.target, { minimum_totals: { ATT_PCT: 8, BOSS_DAMAGE_PCT: 8 }, lines: [{ option_id: 'legendary:ATT_PCT' }, null, null], order: 'ordered' })
  assert.equal(payload.current_lines, undefined)
  assert.deepEqual(rollingPayload({ ...rolling, totals: [], order: 'unordered', lines: ['unique:ATT_PCT', '', ''] }, catalog, '0').target.lines[0], { option_id: 'unique:ATT_PCT' })
})
test('known current lines require three valid ordered options', () => {
  assert.throws(() => rollingPayload({ ...rolling, useCurrent: true }, catalog, '0'))
  const ids = ['legendary:STR', 'unique:STR', 'unique:STR']
  assert.deepEqual(rollingPayload({ ...rolling, useCurrent: true, currentLines: ids }, catalog, '0').current_lines, ids)
  assert.throws(() => rollingPayload({ ...rolling, useCurrent: true, currentLines: ['unique:STR', ...ids.slice(1)] }, catalog, '0'))
})
test('empty, malformed, duplicate and unavailable targets are rejected', () => {
  for (const patch of [{ totals: [], lines: ['', '', ''] }, { rank: 'normal' }, { level: '0' },
    { lines: ['unknown', '', ''] }, { totals: [{ effect: 'ATT_PCT', target: '' }] },
    { totals: [{ effect: 'ATT_PCT', target: 'NaN' }] }, { totals: [{ effect: 'ATT_PCT', target: '-1' }] },
    { totals: [{ effect: 'ATT_PCT', target: '1' }, { effect: 'ATT_PCT', target: '2' }] }]) {
    assert.throws(() => rollingPayload({ ...rolling, ...patch }, catalog, '0'))
  }
  assert.throws(() => rollingPayload(rolling, catalog, '9007199254740992'))
})
