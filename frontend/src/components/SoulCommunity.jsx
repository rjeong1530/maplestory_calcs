import { useEffect, useRef, useState } from 'react'
import { apiRequest } from '../api'
import { ContentCard, InputField, SelectField, PrimaryButton, SecondaryButton } from '../ui'
import { COMMUNITY_STORAGE_KEY, CONTRIBUTOR_STORAGE_KEY, MAX_ETHER_PRICE, prepareAttemptReport,
  saveCommunityState, afterAttemptSaved, soulCount, soulPercent } from '../data/soulAmplification'

const fresh = () => ({ run: null, pending: null })
const rateInterval = values => values ? values.map(soulPercent).join(' – ') : '—'
const average = data => `${soulCount(data.mean)}${data.ci95 ? ` (95% CI ${data.ci95.map(soulCount).join(' – ')})` : ' (CI unavailable)'}`

export default function SoulCommunity({ rules }) {
  const [participating, setParticipating] = useState(false)
  const [history, setHistory] = useState(fresh)
  const [fields, setFields] = useState({ level: '1', failures: '0', price: '0', outcome: '' })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [stats, setStats] = useState(null)
  const [statsError, setStatsError] = useState('')
  const [statsBusy, setStatsBusy] = useState(false)
  const posting = useRef(false)
  const request = useRef(null)
  const statsRequest = useRef(null)
  useEffect(() => () => { request.current?.abort(); statsRequest.current?.abort() }, [])

  function join(checked) {
    setParticipating(checked)
    if (!checked) return
    try {
      const saved = JSON.parse(localStorage.getItem(COMMUNITY_STORAGE_KEY) || 'null') || fresh()
      if (!saved || typeof saved !== 'object' || !Object.hasOwn(saved, 'pending') || !Object.hasOwn(saved, 'run')) throw new Error('Invalid saved report')
      setHistory(saved)
      const record = saved.pending || saved.run
      if (record) setFields({ level: String(record.target_level), failures: String(record.failed_attempts), price: String(record.ether_price ?? 0),
        outcome: saved.pending ? (record.success ? 'success' : 'failure') : '' })
    } catch { setError('Browser storage is unavailable or the saved history is invalid. Recording requires local storage for safe retries.') }
  }
  async function submit(event) {
    event.preventDefault()
    if (posting.current) return
    posting.current = true; setBusy(true); setError(''); setMessage('')
    const controller = new AbortController()
    request.current = controller
    try {
      let payload = history.pending
      if (!payload) {
        let contributor = localStorage.getItem(CONTRIBUTOR_STORAGE_KEY)
        if (!contributor) { contributor = crypto.randomUUID(); localStorage.setItem(CONTRIBUTOR_STORAGE_KEY, contributor) }
        payload = prepareAttemptReport({ ...fields, success: fields.outcome === '' ? null : fields.outcome === 'success' }, rules, {
          contributor_id: contributor, run_id: history.run?.run_id || crypto.randomUUID(), request_id: crypto.randomUUID(),
        })
        const pending = { ...history, pending: payload }
        saveCommunityState(localStorage, pending)
        setHistory(pending)
      }
      await apiRequest('/api/soul-amplification-attempts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), signal: controller.signal })
      const next = afterAttemptSaved(payload)
      saveCommunityState(localStorage, next)
      if (!controller.signal.aborted) {
        setHistory(next)
        setFields(current => ({ ...current, failures: String(next.run?.failed_attempts ?? 0), outcome: '' }))
        setMessage(payload.success ? 'Success recorded. This upgrade is complete.' : 'Failure recorded. The next attempt’s pity count is ready.')
      }
    } catch (error) { if (!controller.signal.aborted) setError(error.message) }
    finally { posting.current = false; if (!controller.signal.aborted) setBusy(false) }
  }
  function reset() {
    if (!window.confirm(history.pending
      ? 'This report may already have been saved. Retry it first if possible. Discard the pending local report and start a different upgrade?'
      : 'Start a different upgrade? The unfinished history will remain partial and will not count in completed-upgrade averages.')) return
    try { saveCommunityState(localStorage, fresh()); setHistory(fresh()); setFields({ level: '1', failures: '0', price: '0', outcome: '' }); setError(''); setMessage('') }
    catch { setError('Could not reset browser storage.') }
  }
  async function loadStats() {
    statsRequest.current?.abort()
    const controller = new AbortController()
    statsRequest.current = controller
    setStatsBusy(true); setStatsError('')
    try {
      const response = await apiRequest('/api/soul-amplification-community', { signal: controller.signal })
      if (!controller.signal.aborted) setStats(response)
    } catch (error) { if (!controller.signal.aborted) setStatsError(error.message) }
    finally { if (!controller.signal.aborted) setStatsBusy(false) }
  }
  const stage = rules.stages[fields.level]
  const guaranteed = Number(fields.failures) === stage?.pity_failures
  const locked = busy || !!history.pending
  return <ContentCard className="soul-community">
    <h2 className="mw-heading">Community attempts · self-reported</h2>
    <p>Participation is optional. Only manually submitted, actual in-game attempts are recorded. Calculator use is never counted as an attempt, and reports never change theoretical odds.</p>
    <p className="mw-help">An anonymous ID and pending reports are saved in this browser. The server stores that ID, upgrade history, reported outcomes, prices, ruleset and timestamps—not your character or account. Anonymous browser IDs are not verified unique people.</p>
    <label><input type="checkbox" checked={participating} disabled={busy} onChange={e => join(e.target.checked)} /> I want to record actual amplification attempts</label>
    {participating && <form onSubmit={submit}>
      <p className="mw-help">Record every attempt in the same upgrade. Starting partway through is allowed, but partial histories are excluded from completed-upgrade averages. Prices are the actual value per Ether for this attempt.</p>
      <div className="soul-fields">
        <SelectField label="Reported target level" value={fields.level} disabled={locked || !!history.run}
          onChange={e => setFields(current => ({ ...current, level: e.target.value, failures: '0', outcome: '' }))}>
          {[1, 2, 3, 4].map(level => <option key={level}>{level}</option>)}
        </SelectField>
        <InputField label="Failures before this actual attempt" type="number" min="0" max={stage?.pity_failures} step="1" required
          value={fields.failures} disabled={locked || !!history.run} onChange={e => setFields(current => ({ ...current, failures: e.target.value, outcome: '' }))} />
        <InputField label="Actual Soul Ether price" type="number" min="0" max={MAX_ETHER_PRICE} step="1" required value={fields.price}
          disabled={locked} onChange={e => setFields(current => ({ ...current, price: e.target.value }))} />
        <SelectField label="Actual outcome" required value={fields.outcome} disabled={locked} onChange={e => setFields(current => ({ ...current, outcome: e.target.value }))}>
          <option value="">Choose outcome</option><option value="success">Success</option><option value="failure" disabled={guaranteed}>Failure</option>
        </SelectField>
      </div>
      <p>Expected success: <strong>{soulPercent(stage?.success_probabilities[Number(fields.failures)])}</strong> · Pity guaranteed: {guaranteed ? 'Yes' : 'No'}<br />{rules.region} · {rules.ruleset_version}</p>
      <div className="soul-actions"><PrimaryButton type="submit" disabled={busy}>{busy ? 'Saving…' : history.pending ? 'Retry same report' : 'Record actual attempt'}</PrimaryButton>
        {(history.run || history.pending) && <SecondaryButton disabled={busy} onClick={reset}>{history.pending ? 'Discard pending local report' : 'Start a different upgrade'}</SecondaryButton>}</div>
      {message && <p role="status">{message}</p>}
    </form>}
    {error && <p role="alert">{error}</p>}
    <div className="soul-actions"><SecondaryButton disabled={statsBusy} onClick={loadStats}>{statsBusy ? 'Loading community data…' : stats ? 'Refresh community statistics' : 'View community statistics'}</SecondaryButton></div>
    {statsError && <p role="alert">{statsError} The calculator remains available.</p>}
    {stats && <>
      <p>{soulCount(stats.unique_contributors)} unique anonymous browser contributors · {soulCount(stats.attempts)} recorded attempts · {soulCount(stats.successes)} successes · {soulCount(stats.failures)} failures</p>
      <p>Observed success: {soulPercent(stats.observed_rate)} (95% CI {rateInterval(stats.observed_rate_ci95)}) · Expected for these attempts: {soulPercent(stats.expected_rate)}</p>
      <p className="mw-help">Expected rates average the stored probability of each attempt, including its pity count. Self-selection, missing attempts, duplicate identities and false reports can bias these data. Rates use approximate Wilson 95% intervals; mean intervals are normal approximations and require at least two complete histories. Completed-only averages can favor faster upgrades. Cached for up to {stats.cache_seconds} seconds.</p>
      <div className="soul-table-wrap"><table><caption>Recorded attempts by stage · {stats.ruleset_version}</caption><thead><tr>
        <th>Target</th><th>Attempts</th><th>Completed upgrades</th><th>Success / failure</th><th>Observed rate (95% CI)</th><th>Expected rate</th>
      </tr></thead><tbody>{stats.stages.map(row => <tr key={row.target_level}><th>{row.target_level}</th><td>{row.attempts}</td><td>{row.completed_upgrades}</td>
        <td>{row.successes} / {row.failures}</td><td>{soulPercent(row.observed_rate)} ({rateInterval(row.observed_rate_ci95)})</td><td>{soulPercent(row.expected_rate)}</td></tr>)}</tbody></table></div>
      {stats.stages.map(row => <details key={row.target_level}><summary>Stage {row.target_level}: completed histories and pity counts</summary>
        <p>Full completed histories: {row.complete_histories} · Partial histories: {row.partial_histories} · Still in progress: {row.in_progress}</p>
        <p>Average attempts: {average(row.averages.attempt_count)} · Theoretical from zero failures: {soulCount(row.expected_attempts)}</p>
        <p>Average enhancement cost: {average(row.averages.enhancement)} · Theoretical: {soulCount(row.expected_enhancement_cost)}</p>
        <p>Average total cost including reported Ether prices: {average(row.averages.total)}</p>
        <div className="soul-table-wrap"><table><caption>Stage {row.target_level} success by prior failures</caption><thead><tr><th>Prior failures</th><th>Sample size</th><th>Successes</th><th>Observed (95% CI)</th><th>Expected</th></tr></thead><tbody>
          {row.by_pity.map(bin => <tr key={bin.failed_attempts}><th>{bin.failed_attempts}</th><td>{bin.attempts}</td><td>{bin.successes}</td><td>{soulPercent(bin.observed_rate)} ({rateInterval(bin.observed_rate_ci95)})</td><td>{soulPercent(bin.expected_rate)}</td></tr>)}
          {!row.by_pity.length && <tr><td colSpan="5">No reports yet.</td></tr>}
        </tbody></table></div>
      </details>)}
    </>}
  </ContentCard>
}
