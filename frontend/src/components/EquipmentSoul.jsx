import { useState } from 'react'
import { soulEligible, soulRequiresLiberation, soulConfig, soulRanks, newEquipmentSoul, soulOptions, changeSoulAmplification, soulLineStats } from '../data/equipmentSoul'
import { optionLabel, rankLabel } from '../data/soulPotential'

function SoulNumberInput({ value, max, onChange, integer = true }) {
  const [draft, setDraft] = useState(null)
  const normalize = number => Math.max(0, Math.min(max, integer ? Math.trunc(number) : number))
  return <input type="number" min="0" max={max} step={integer ? 1 : 'any'} value={draft ?? value}
    onChange={event => {
      setDraft(event.target.value)
      if (Number.isFinite(event.target.valueAsNumber)) onChange(normalize(event.target.valueAsNumber))
    }}
    onBlur={event => {
      onChange(normalize(Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : 0))
      setDraft(null)
    }} />
}

export default function EquipmentSoul({ item, onChange }) {
  const [liberated, setLiberated] = useState(false)
  const [pendingLines, setPendingLines] = useState(['', '', ''])
  if (!soulEligible(item)) return null
  const soul = item.soul
  const genesis = soulRequiresLiberation(item)
  const update = patch => onChange({ soul: { ...soul, ...patch } })
  const choose = (index, id) => {
    const ids = soul.lines.length ? soul.lines.map(line => line.option_id) : [...pendingLines]
    ids[index] = id
    setPendingLines(ids)
    if (ids.every(Boolean)) update({ lines: ids.map(option_id => ({ option_id, source_rank: soulConfig.options[option_id].source_rank })) })
  }
  return <section className="equipment-soul col-span-full" aria-label="Equipment Soul configuration">
    <h4>Soul Amplification &amp; Potential (KMS)</h4>
    <p className="mw-help">Opt in for verified KMS rules. GMS rates are not available. Requires a permanent weapon with a Magnificent Soul.</p>
    {!soul && genesis && <label><input type="checkbox" checked={liberated} onChange={e => setLiberated(e.target.checked)} /> Genesis second liberation quest completed</label>}
    <label><input type="checkbox" checked={!!soul} disabled={!soul && genesis && !liberated}
      onChange={e => { setPendingLines(['', '', '']); onChange({ soul: e.target.checked ? { ...newEquipmentSoul(), genesis_liberated: liberated } : undefined }) }} /> Configure Magnificent Soul (KMS)</label>
    {soul && <>
      <label>Amplification level<select value={soul.amplification} onChange={e => { if (e.target.value === '0') setPendingLines(['', '', '']); onChange({ soul: changeSoulAmplification(soul, Number(e.target.value)) }) }}>
        {[0, 1, 2, 3, 4].map(level => <option key={level} value={level}>{level}</option>)}
      </select></label>
      {soul.amplification < 4 && <label>Failed amplification attempts<SoulNumberInput key={soul.amplification} max={soulConfig.amplification[soul.amplification + 1].pity_failures}
        value={soul.amplification_pity ?? 0} onChange={value => update({ amplification_pity: value })} /></label>}
      {soul.amplification > 0 && <>
        <label>Soul Potential rank<select value={soul.rank} onChange={e => { setPendingLines(['', '', '']); update({ rank: e.target.value, lines: [], tier_up_pity: 0 }) }}>
          {soulRanks.map(rank => <option key={rank} value={rank}>{rankLabel(rank)}</option>)}
        </select></label>
        <p className="mw-help">Record all three lines. Changing rank clears lines; amplification levels 1–4 retain their identities.</p>
        {!soul.lines.length && pendingLines.some(Boolean) && <p role="status">Select all three lines to save them. Partial selections are not saved.</p>}
        <section className="equipment-summary-section [&_select]:py-1.75 [&_select]:px-2">
          <div className="equipment-section-heading">
            <h4>Soul Potential</h4>
            <span>{soul.lines.length} lines configured</span>
          </div>
          <div className="current-potential-lines">
            {[0, 1, 2].map(index => <div className="current-stat-row" key={index}>
              <span className="potential-line-number">Line {index + 1}</span>
              <label className="potential-effect-control col-span-2">
                <span className="sr-only">Soul line {index + 1}</span>
                <select value={soul.lines[index]?.option_id ?? pendingLines[index]} onChange={e => choose(index, e.target.value)}>
                  <option value="" disabled>Not recorded</option>
                  {soulOptions(soul.rank, index).map(id => <option key={id} value={id}>{optionLabel(soulConfig.options[id], soul.amplification)} · {soulConfig.options[id].source_rank === soul.rank ? 'Prime' : 'Non-prime'} ({soulConfig.options[id].source_rank})</option>)}
                </select>
              </label>
            </div>)}
          </div>
          {soul.lines.length > 0 && <button type="button" className="secondary mt-2 text-[12px]" onClick={() => { setPendingLines(['', '', '']); update({ lines: [] }) }}>Clear Soul lines</button>}
        </section>
        {soul.rank !== 'legendary' && <label>Tier-up pity count<SoulNumberInput key={`${soul.amplification}-${soul.rank}`} max={soulConfig.potential[soul.rank].pity_failures} value={soul.tier_up_pity ?? 0}
          onChange={value => update({ tier_up_pity: value })} /></label>}
        <label><input type="checkbox" checked={soul.miracle_time ?? false} onChange={e => update({ miracle_time: e.target.checked })} /> Soul Miracle Time</label>
      </>}
      <details><summary>Soul Ether prices and original Magnificent Soul bonus</summary>
        {[1, 2, 3, 4].map(level => <label key={level}>Level {level} Ether price (mesos)<SoulNumberInput max={1e15} value={soul.ether_prices[level] ?? 0}
          onChange={value => update({ ether_prices: { ...soul.ether_prices, [level]: value } })} /></label>)}
        <p className="mw-help">The original Magnificent Soul bonus stays separate from the three Soul Potential lines and is counted once. Ether price 0 excludes its purchase cost.</p>
        <label>Original Soul bonus<select value={soul.magnificent_stats[0]?.effect ?? ''} onChange={e => update({ magnificent_stats: e.target.value ? [{ effect: e.target.value, value: Math.min(e.target.value === 'IED_PCT' ? 100 : 100000, soul.magnificent_stats[0]?.value ?? 0) }, ...soul.magnificent_stats.slice(1)] : [] })}>
          <option value="">Not recorded</option>{[...new Set(Object.values(soulConfig.options).map(option => option.effect))].map(effect => <option key={effect}>{effect}</option>)}
        </select></label>
        {!!soul.magnificent_stats.length && <label>Original bonus value<SoulNumberInput key={soul.magnificent_stats[0].effect} integer={false} max={soul.magnificent_stats[0].effect === 'IED_PCT' ? 100 : 100000} value={soul.magnificent_stats[0].value}
          onChange={value => update({ magnificent_stats: [{ ...soul.magnificent_stats[0], value }, ...soul.magnificent_stats.slice(1)] })} /></label>}
      </details>
      {!!soul.lines.length && <p className="mw-help">Soul Potential: {soulLineStats(soul).map(line => `${line.effect} +${line.value}`).join(' · ')}</p>}
    </>}
  </section>
}
