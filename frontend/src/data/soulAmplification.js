export const COMMUNITY_STORAGE_KEY = 'maple-workshop-soul-attempt-v1'
export const CONTRIBUTOR_STORAGE_KEY = 'maple-workshop-soul-contributor-v1'
export const MAX_ETHER_PRICE = 1e12
export const soulCount = value => value == null ? '—' : value.toLocaleString('en-US', { maximumFractionDigits: 2 })
export const soulPercent = value => value == null ? '—' : `${(value * 100).toFixed(2)}%`

function integer(value, label, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) {
    throw new Error(`${label} must be a whole number from ${min} to ${max}.`)
  }
  return Number(value)
}

export function amplificationPayload(fields, rules) {
  const current = integer(fields.current, 'Current level', 0, 4)
  const target = integer(fields.target, 'Target level', current, 4)
  const failures = integer(fields.failures, 'Failed attempts', 0, current === target ? 0 : rules.stages[current + 1].pity_failures)
  return { region: rules.region, current_level: current, target_level: target, failed_attempts: failures,
    ether_prices: Object.fromEntries([1, 2, 3, 4].map(level => [level, integer(fields.prices[level], `Level ${level} Ether price`, 0, MAX_ETHER_PRICE)])),
    budget: integer(fields.budget, 'Budget'), include_budget_distribution: true }
}

export function prepareAttemptReport(fields, rules, identity) {
  const level = integer(fields.level, 'Target level', 1, 4)
  const failures = integer(fields.failures, 'Failed attempts', 0, rules.stages[level].pity_failures)
  if (typeof fields.success !== 'boolean') throw new Error('Select success or failure.')
  if (!fields.success && failures === rules.stages[level].pity_failures) throw new Error('A guaranteed pity attempt cannot fail.')
  return { ...identity, region: rules.region, ruleset_version: rules.ruleset_version,
    target_level: level, failed_attempts: failures, success: fields.success,
    ether_price: integer(fields.price, 'Actual Ether price', 0, MAX_ETHER_PRICE) }
}

export function saveCommunityState(storage, state) {
  // Save the idempotency key BEFORE sending. Failure to persist blocks submission.
  storage.setItem(COMMUNITY_STORAGE_KEY, JSON.stringify(state))
}

export function afterAttemptSaved(payload) {
  return { pending: null, run: payload.success ? null : {
    run_id: payload.run_id, target_level: payload.target_level,
    failed_attempts: payload.failed_attempts + 1, ruleset_version: payload.ruleset_version,
  } }
}
