import { useEffect, useRef, useState } from 'react'
import { apiRequest } from '../api'
import { ContentCard, InputField, SelectField, PrimaryButton, SecondaryButton } from '../ui'
import { amplificationPayload, MAX_ETHER_PRICE, soulCount, soulPercent } from '../data/soulAmplification'
import StarForceProbabilityChart from './StarForceProbabilityChart'
import SoulCommunity from './SoulCommunity'
import './soul-workshop.css'

export default function SoulAmplificationCalculator() {
  const [rules, setRules] = useState(null)
  const [rulesError, setRulesError] = useState('')
  const [retry, setRetry] = useState(0)
  const [fields, setFields] = useState({ current: '0', target: '1', failures: '0', prices: { 1: '0', 2: '0', 3: '0', 4: '0' }, budget: '10000000000' })
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(null)
  useEffect(() => {
    const controller = new AbortController()
    apiRequest('/api/soul-amplification-rules', { signal: controller.signal }).then(setRules)
      .catch(error => { if (!controller.signal.aborted) setRulesError(error.message) })
    return () => { controller.abort(); request.current?.abort() }
  }, [retry])

  function change(patch) {
    request.current?.abort()
    setBusy(false); setResult(null); setError('')
    setFields(current => ({ ...current, ...patch }))
  }
  async function calculate(event) {
    event.preventDefault()
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setBusy(true); setError(''); setResult(null)
    try {
      const payload = amplificationPayload(fields, rules)
      const response = await apiRequest('/api/soul-amplification-estimate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal,
      })
      if (!controller.signal.aborted) setResult(response)
    } catch (error) { if (!controller.signal.aborted) setError(error.message) }
    finally { if (!controller.signal.aborted) setBusy(false) }
  }
  if (!rules) return <ContentCard><p role={rulesError ? 'alert' : 'status'}>{rulesError || 'Loading KMS Soul rules…'}</p>
    {rulesError && <SecondaryButton onClick={() => { setRulesError(''); setRetry(value => value + 1) }}>Retry connection</SecondaryButton>}</ContentCard>
  const active = Number(fields.current) < Number(fields.target)
  const stage = active ? rules.stages[Number(fields.current) + 1] : null
  const probability = stage?.success_probabilities[Number(fields.failures)]
  return <div className="soul-calculator">
    <ContentCard>
      <p className="mw-help">KMS rules · {rules.ruleset_version}. GMS rates are not assumed. All prices and costs are mesos.</p>
      <form onSubmit={calculate}>
        <div className="soul-fields">
          <SelectField label="Current amplification" value={fields.current} onChange={e => change({ current: e.target.value, target: String(Math.max(Number(fields.target), Number(e.target.value))), failures: '0' })}>
            {[0, 1, 2, 3, 4].map(level => <option key={level} value={level}>{level}</option>)}
          </SelectField>
          <SelectField label="Target amplification" value={fields.target} onChange={e => change({ target: e.target.value, failures: '0' })}>
            {[0, 1, 2, 3, 4].filter(level => level >= Number(fields.current)).map(level => <option key={level} value={level}>{level}</option>)}
          </SelectField>
          <InputField label="Current failed attempt count" type="number" min="0" max={stage?.pity_failures ?? 0} step="1" required
            value={fields.failures} onChange={e => change({ failures: e.target.value })} />
          <InputField label="Available meso budget" type="number" min="0" max={Number.MAX_SAFE_INTEGER} step="1" required
            value={fields.budget} onChange={e => change({ budget: e.target.value })} />
          {[1, 2, 3, 4].map(level => <InputField key={level} label={`Level ${level} Soul Ether price`} hint="Mesos per Ether; 0 values owned materials at zero."
            type="number" min="0" max={MAX_ETHER_PRICE} step="1" required value={fields.prices[level]}
            onChange={e => change({ prices: { ...fields.prices, [level]: e.target.value } })} />)}
        </div>
        <div className="soul-pity" aria-live="polite">
          {stage ? <><p>Next attempt success: <strong>{soulPercent(probability)}</strong>{Number(fields.failures) === stage.pity_failures ? ' · Guaranteed by pity' : ''}</p>
            <label htmlFor="soul-pity-gauge">Pity gauge: {fields.failures || '0'} / {stage.pity_failures} failures</label>
            <progress id="soul-pity-gauge" value={Number(fields.failures) || 0} max={stage.pity_failures} />
            <p className="mw-help">The attempt after filling the gauge is guaranteed and still consumes mesos and one Ether.</p></> : <p>Target already reached. No more attempts are needed.</p>}
        </div>
        <PrimaryButton type="submit" disabled={busy}>{busy ? 'Calculating…' : 'Calculate amplification'}</PrimaryButton>
      </form>
      {error && <p role="alert">{error}</p>}
    </ContentCard>
    {result && <ContentCard aria-label="Soul amplification results">
      <h2 className="mw-heading">Theoretical results</h2>
      <dl className="soul-summary">
        {Object.entries({ 'Expected attempts': result.statistics.attempts.mean,
          'Expected enhancement cost': result.statistics.enhancement_cost.mean,
          'Expected material cost': result.statistics.material_cost.mean,
          'Expected total cost': result.statistics.total_cost.mean,
          'Median total cost': result.statistics.total_cost.median,
          'Minimum total cost': result.statistics.total_cost.minimum,
          'Worst-case total cost': result.statistics.total_cost.maximum,
          'P75 total cost': result.statistics.total_cost.p75, 'P90 total cost': result.statistics.total_cost.p90,
          'P95 total cost': result.statistics.total_cost.p95, 'P99 total cost': result.statistics.total_cost.p99,
        }).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{soulCount(value)}</dd></div>)}
        <div><dt>Success within {soulCount(result.budget)} mesos</dt><dd>{soulPercent(result.probability_within_budget)}</dd></div>
      </dl>
      <h3>Expected material consumption</h3>
      <ul>{Object.entries(result.expected_material_consumption).map(([level, amount]) => <li key={level}>Level {level} Soul Ethers: {soulCount(amount)}</li>)}</ul>
      <StarForceProbabilityChart distribution={result.budget_distribution}
        footnote="Exact cumulative probabilities at sampled budgets. The displayed steps connect samples; use the budget result for your precise amount. Community reports do not change these calculations." />
      <p className="mw-help">Remaining costs only; prior failed attempts are already spent. Percentiles include enhancement and material costs.</p>
    </ContentCard>}
    <SoulCommunity rules={rules} />
  </div>
}
