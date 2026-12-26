import { useEffect, useState } from 'react'
import { apiRequest } from '../api'
import useCalculationRequest from '../hooks/useCalculationRequest'
import { ContentCard, InputField, SelectField, Toggle, Tabs, PrimaryButton, SecondaryButton } from '../ui'
import TargetRow from './TargetRow'
import { LoadingButtonContent, LoadingPlaceholder } from '../ui/loading'
import { soulCount } from '../data/soulAmplification'
import { percentage } from '../data/numberFormat'
import { lineChoices, optionLabel, rankLabel, reconcileLines, tierUpPayload, rollingPayload } from '../data/soulPotential'
import './potential-workshop.css'
import './soul-workshop.css'
import './soul-potential.css'

const percent = probability => probability == null ? '—' : `${percentage(probability * 100)}%`

function LineSelectors({ catalog, rank, level, order = 'ordered', ids, onChange, prefix, required = false }) {
  return <div className="soul-fields">{ids.map((id, index) => <SelectField key={index} label={`${prefix} ${index + 1}`} value={id} required={required}
    onChange={event => onChange(ids.map((value, position) => position === index ? event.target.value : value))}>
    <option value="">{required ? 'Select current option' : 'Any option'}</option>
    {lineChoices(catalog, rank, order, index).map(option => <option key={option.option_id} value={option.option_id}>
      {optionLabel(catalog.options[option.option_id], level)} · {rankLabel(option.source_rank)} · {option.prime ? 'Prime' : 'Non-prime'}
    </option>)}
  </SelectField>)}</div>
}

function Preview({ catalog, ids, level, rank, example }) {
  return <div className="soul-table-wrap soul-potential-preview">
    <h3>{example ? 'Example matching result' : 'Selected exact-line preview'}</h3>
    <p className="mw-help">{example ? 'A matching result selected by the backend, not a guaranteed roll.' : 'Wildcards and total-stat requirements do not identify specific lines. Calculate to see a matching example.'} Amplification changes values while preserving option identity.</p>
    <table><caption>Line values at every amplification level</caption><thead><tr><th>Line / identity</th>{catalog.amplification_levels.map(stage => <th key={stage} aria-current={Number(level) === stage ? 'true' : undefined}>Amplification {stage}</th>)}</tr></thead>
      <tbody>{ids.map((id, index) => <tr key={index}><th>{index + 1}{id && <><br />{rankLabel(catalog.options[id].source_rank)} · {catalog.options[id].source_rank === rank ? 'Prime' : 'Non-prime'}</>}</th>
        {catalog.amplification_levels.map(stage => <td key={stage} aria-current={Number(level) === stage ? 'true' : undefined}>{id ? optionLabel(catalog.options[id], stage) : 'Any option'}</td>)}
      </tr>)}</tbody></table>
  </div>
}

function SoulResults({ result, mode }) {
  const isRoll = mode === 'rolling'
  return <ContentCard aria-label="Soul potential results">
    <h2 className="mw-heading">{isRoll ? 'Potential rolling results' : 'Tier-up results'}</h2>
    {isRoll && <>
      {result.already_satisfied && <p role="status">Your current lines already meet this target. No rerolls are needed.</p>}
      {!result.reachable && <p role="status">This target cannot occur at this rank and amplification level.</p>}
    </>}
    <dl className="soul-summary">
      {isRoll && <><div><dt>Unconditioned target probability</dt><dd>{percent(result.target_probability)}</dd></div>
        <div><dt>Next reroll success probability</dt><dd>{percent(result.next_roll_success_probability)}</dd></div></>}
      <div><dt>Expected rerolls</dt><dd>{result.rerolls.mean == null ? 'Not reachable' : soulCount(result.rerolls.mean)}</dd></div>
      <div><dt>Expected cost (mesos)</dt><dd>{result.costs.mean == null ? 'Not reachable' : soulCount(result.costs.mean)}</dd></div>
      {['median', 'p75', 'p90', 'p95', 'p99'].map(key => <div key={key}><dt>{key === 'median' ? 'Median' : key.toUpperCase()} cost (mesos){result.model?.approximate_percentiles?.includes(key) ? ' · approximate' : ''}</dt><dd>{soulCount(result.costs[key])}</dd></div>)}
      {!isRoll && <div><dt>Guaranteed maximum cost (mesos)</dt><dd>{soulCount(result.costs.maximum)}</dd></div>}
      <div><dt>Success within {soulCount(result.budget)} mesos{result.model?.budget_probability_approximate ? ' · approximate' : ''}</dt><dd>{percent(result.probability_within_budget)}</dd></div>
    </dl>
    {isRoll ? <p className="mw-help">Rolling keeps the selected rank fixed; automatic tier-ups are not combined with acquiring lines. Identical consecutive ordered option identities are rejected. Means and variances use that model exactly; probabilities through {result.model.exact_cdf_through_rerolls} rerolls are exact, with a conditional-mean-matched approximation beyond that. {result.model.initial_state === 'known' ? 'The next-roll probability uses your current lines.' : 'Without current lines, the first roll is unconditioned.'} Published line probabilities are normalized for disclosure rounding.</p>
      : <p className="mw-help">Exact finite tier-up calculation. Pity applies to the current rank; later ranks begin at zero failures. The guaranteed attempt still costs mesos.</p>}
  </ContentCard>
}

export default function SoulPotentialCalculator() {
  const [catalog, setCatalog] = useState(null)
  const [catalogError, setCatalogError] = useState('')
  const [reload, setReload] = useState(0)
  const [mode, setMode] = useState('tier')
  const [budget, setBudget] = useState('10000000000')
  const [tier, setTier] = useState({ current: 'rare', target: 'legendary', pity: '0', miracle: false })
  const [rolling, setRolling] = useState({ rank: 'legendary', level: '1', order: 'ordered', lines: ['', '', ''],
    totals: [{ id: 0, effect: 'ATT_PCT', target: '2' }], currentLines: ['', '', ''], useCurrent: false })
  const [nextId, setNextId] = useState(1)
  const [validation, setValidation] = useState('')
  const request = useCalculationRequest(JSON.stringify({ mode, budget, tier, rolling }))
  useEffect(() => {
    const controller = new AbortController()
    apiRequest('/api/soul-potential-options?region=KMS', { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setCatalog(data)
    }).catch(error => { if (!controller.signal.aborted) setCatalogError(error.message) })
    return () => controller.abort()
  }, [reload])
  function updateTier(patch) { request.clear(); setValidation(''); setTier(current => ({ ...current, ...patch })) }
  function updateRoll(patch) { request.clear(); setValidation(''); setRolling(current => ({ ...current, ...patch })) }
  function changeRank(rank) {
    updateRoll({ rank, lines: reconcileLines(rolling.lines, catalog, rank, rolling.order),
      currentLines: reconcileLines(rolling.currentLines, catalog, rank) })
  }
  function submit(event) {
    event.preventDefault(); setValidation('')
    try {
      const payload = mode === 'tier' ? tierUpPayload(tier, catalog, budget) : rollingPayload(rolling, catalog, budget)
      request.run(mode === 'tier' ? '/api/soul-potential-tier-up' : '/api/soul-potential-roll', payload)
    } catch (error) { setValidation(error.message) }
  }
  if (!catalog) return <ContentCard>{catalogError ? <><p role="alert">{catalogError}</p><SecondaryButton onClick={() => { setCatalogError(''); setReload(value => value + 1) }}>Retry connection</SecondaryButton></>
    : <LoadingPlaceholder label="Loading Soul Potential options…" />}</ContentCard>
  const activeTier = catalog.tiers[tier.current]
  const maxPity = tier.current === tier.target ? 0 : activeTier.pity_failures
  const rankOptions = catalog.ranks.map(rank => <option key={rank} value={rank}>{rankLabel(rank)}</option>)
  const tierFields = <div className="soul-fields">
    <SelectField label="Current potential rank" value={tier.current} onChange={e => {
      const current = e.target.value
      updateTier({ current, target: catalog.ranks.indexOf(tier.target) < catalog.ranks.indexOf(current) ? current : tier.target, pity: '0' })
    }}>{rankOptions}</SelectField>
    <SelectField label="Target potential rank" value={tier.target} onChange={e => updateTier({ target: e.target.value, pity: '0' })}>
      {catalog.ranks.slice(catalog.ranks.indexOf(tier.current)).map(rank => <option key={rank} value={rank}>{rankLabel(rank)}</option>)}
    </SelectField>
    <InputField label="Current tier-up pity count" type="number" min="0" max={maxPity} step="1" required value={tier.pity} onChange={e => updateTier({ pity: e.target.value })} />
    <Toggle label="Miracle Time" checked={tier.miracle} onChange={e => updateTier({ miracle: e.target.checked })} />
    <p className="mw-help">{tier.current === tier.target ? 'Target rank already reached.' : `Published rate: ${tier.miracle ? activeTier.miracle_time_tier_up_percent : activeTier.tier_up_percent}%. Pity fills after ${maxPity} failed rerolls; the following attempt is guaranteed. Cost per reroll: ${soulCount(activeTier.reroll_meso_cost)} mesos.`}</p>
  </div>
  const rollingFields = <>
    <div className="soul-fields">
      <SelectField label="Rolling potential rank" value={rolling.rank} onChange={e => changeRank(e.target.value)}>{rankOptions}</SelectField>
      <SelectField label="Amplification level" value={rolling.level} onChange={e => updateRoll({ level: e.target.value })}>
        {catalog.amplification_levels.map(level => <option key={level} value={level}>{level}</option>)}
      </SelectField>
      <SelectField label="Line target order" value={rolling.order} onChange={e => updateRoll({ order: e.target.value, lines: reconcileLines(rolling.lines, catalog, rolling.rank, e.target.value) })}>
        <option value="ordered">Ordered (specific positions)</option><option value="unordered">Unordered (any distinct positions)</option>
      </SelectField>
    </div>
    <p className="mw-help">Prime means the option’s source rank equals the potential rank; non-prime comes from the rank below. Equal displayed values remain distinct options. Each reroll costs {soulCount(catalog.tiers[rolling.rank].reroll_meso_cost)} mesos.</p>
    <h3>Exact line targets</h3>
    <LineSelectors catalog={catalog} rank={rolling.rank} level={rolling.level} order={rolling.order} ids={rolling.lines} onChange={lines => updateRoll({ lines })} prefix="Exact line" />
    <h3>Minimum total stats</h3>
    <p className="mw-help">All listed totals and exact-line requirements must be met together. All Stats% contributes to STR/DEX/INT/LUK; IED stacks multiplicatively. Remove all totals for exact-line-only targeting.</p>
    <div className="target-list">{rolling.totals.map((row, index) => <TargetRow key={row.id} row={row} index={index} effects={catalog.total_effects}
      usedEffects={rolling.totals.filter(other => other.id !== row.id).map(other => other.effect)} canRemove
      onUpdate={patch => updateRoll({ totals: rolling.totals.map(other => other.id === row.id ? { ...other, ...patch } : other) })}
      onRemove={() => updateRoll({ totals: rolling.totals.filter(other => other.id !== row.id) })} />)}</div>
    <SecondaryButton disabled={rolling.totals.length >= catalog.total_effects.length} onClick={() => {
      const effect = catalog.total_effects.find(effect => !rolling.totals.some(row => row.effect === effect))
      updateRoll({ totals: [...rolling.totals, { id: nextId, effect, target: '1' }] }); setNextId(value => value + 1)
    }}>Add stat requirement</SecondaryButton>
    <div className="soul-actions"><Toggle label="Use my known current lines" checked={rolling.useCurrent} onChange={e => updateRoll({ useCurrent: e.target.checked })} /></div>
    {rolling.useCurrent && <LineSelectors catalog={catalog} rank={rolling.rank} level={rolling.level} ids={rolling.currentLines}
      onChange={currentLines => updateRoll({ currentLines })} prefix="Current line" required />}
  </>
  return <div className="potential-workspace soul-potential-workspace">
    <ContentCard>
      <p className="mw-help">KMS Soul Potential · verified {catalog.verified_at}. No GMS or normal/Bonus Potential rates are assumed.</p>
      <form onSubmit={submit}>
        <Tabs label="Soul Potential mode" value={mode} onChange={value => { request.clear(); setMode(value); setValidation('') }} tabs={[
          { value: 'tier', label: 'Tier-up', content: <fieldset disabled={mode !== 'tier'} className="soul-mode-fields"><legend className="sr-only">Tier-up settings</legend>{tierFields}</fieldset> },
          { value: 'rolling', label: 'Potential rolling', content: <fieldset disabled={mode !== 'rolling'} className="soul-mode-fields"><legend className="sr-only">Rolling settings</legend>{rollingFields}</fieldset> },
        ]} />
        <InputField label="Available meso budget" type="number" min="0" max={Number.MAX_SAFE_INTEGER} step="1" required value={budget} onChange={e => { request.clear(); setBudget(e.target.value); setValidation('') }} />
        <div className="soul-actions"><PrimaryButton type="submit" disabled={request.busy}><LoadingButtonContent busy={request.busy}>{mode === 'tier' ? 'Calculate tier-up' : 'Calculate Soul Potential'}</LoadingButtonContent></PrimaryButton></div>
      </form>
      {(validation || request.error) && <p role="alert">{validation || request.error}</p>}
      {request.error && <SecondaryButton onClick={request.retry}>Retry calculation</SecondaryButton>}
      {request.busy && <p role="status">Calculating from the backend Soul model…</p>}
    </ContentCard>
    {request.result && !request.busy && <SoulResults result={request.result} mode={mode} />}
    {mode === 'rolling' && <ContentCard><Preview catalog={catalog} level={rolling.level} rank={rolling.rank}
      ids={request.result?.example_lines || rolling.lines} example={!!request.result?.example_lines} /></ContentCard>}
  </div>
}
