import test from 'node:test'
import assert from 'node:assert/strict'
import config from '../../backend/data/soul_kms.json' with { type: 'json' }
import { amplificationPayload, prepareAttemptReport, afterAttemptSaved, saveCommunityState, COMMUNITY_STORAGE_KEY } from '../src/data/soulAmplification.js'
import { PAGE_PATHS, pageForPath } from '../src/data/routes.js'
import { PAGE_CONTENT } from '../src/data/pageContent.js'

const rules = { region: 'KMS', ruleset_version: config.amplification_ruleset_version, stages: config.amplification }
const fields = { current: '0', target: '4', failures: '25', prices: { 1: '1', 2: '2', 3: '3', 4: '4' }, budget: '10000000000' }
test('Soul route has public metadata', () => {
  assert.equal(pageForPath(PAGE_PATHS.soul), 'soul')
  assert.match(PAGE_CONTENT.soul.description, /KMS/)
})
test('calculator sends validated engine inputs and asks for chart samples', () => {
  const payload = amplificationPayload(fields, rules)
  assert.equal(payload.failed_attempts, 25)
  assert.equal(payload.include_budget_distribution, true)
  assert.deepEqual(payload.ether_prices, { 1: 1, 2: 2, 3: 3, 4: 4 })
  assert.equal(Object.hasOwn(payload, 'contributor_id'), false)
  for (const override of [{ failures: '26' }, { failures: '' }, { budget: '-1' }, { current: '4', target: '1' }, { failures: '1.2' }]) {
    assert.throws(() => amplificationPayload({ ...fields, ...override }, rules))
  }
  assert.equal(amplificationPayload({ ...fields, current: '4', target: '4', failures: '0' }, rules).current_level, 4)
})
test('reports contain actual outcomes and ruleset, never client asserted probability', () => {
  const identity = { contributor_id: 'browser', run_id: 'upgrade', request_id: 'attempt' }
  const report = prepareAttemptReport({ level: '1', failures: '25', success: true, price: '123' }, rules, identity)
  assert.equal(report.ruleset_version, config.amplification_ruleset_version)
  assert.equal(report.ether_price, 123)
  assert.equal(Object.hasOwn(report, 'expected_probability'), false)
  assert.throws(() => prepareAttemptReport({ level: '1', failures: '25', success: false, price: '0' }, rules, identity))
  assert.throws(() => prepareAttemptReport({ level: '2', failures: '0', success: null, price: '0' }, rules, identity))
})
test('failure continues same history, success completes it, retries preserve identity', () => {
  const report = { target_level: 1, failed_attempts: 3, success: false, run_id: 'same', request_id: 'same-attempt', ruleset_version: 'version' }
  const calls = []
  const storage = { setItem: (...args) => calls.push(args) }
  saveCommunityState(storage, { run: null, pending: report })
  const persisted = JSON.parse(calls[0][1])
  assert.equal(calls[0][0], COMMUNITY_STORAGE_KEY)
  assert.equal(persisted.pending.request_id, report.request_id)
  assert.equal(afterAttemptSaved(report).run.run_id, 'same')
  assert.equal(afterAttemptSaved(report).run.failed_attempts, 4)
  assert.deepEqual(afterAttemptSaved({ ...report, success: true }), { run: null, pending: null })
  assert.throws(() => saveCommunityState({ setItem() { throw new Error('Storage blocked') } }, persisted))
})
