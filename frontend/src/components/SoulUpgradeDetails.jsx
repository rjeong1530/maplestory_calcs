import { effectLabels } from '../ui/potentialLabels'
import { rankLabel, soulUpgradeLabel } from '../data/soulPotential'

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const mesos = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })

export default function SoulUpgradeDetails({ entry }) {
  const costs = [
    ['Amplification', entry.enhancement_cost_mesos], ['Soul Ethers', entry.material_cost_mesos],
    ['Rank upgrades', entry.tier_up_cost_mesos], ['Rerolls', entry.reroll_cost_mesos],
  ].filter(([, cost]) => cost > 0)
  const materials = Object.entries(entry.expected_material_consumption ?? {}).filter(([, count]) => count > 0)
  const gains = Object.entries(entry.scored_stat_gains ?? {}).filter(([, gain]) => Math.abs(gain) >= 0.005)
  const retainsLines = Boolean(entry.retained_lines)
  return <>
    <p><strong>Upgrade:</strong> {soulUpgradeLabel(entry)}</p>
    <p><strong>Target:</strong> Amplification {entry.target_amplification} · {rankLabel(entry.target_rank)}</p>
    <p>{retainsLines ? 'Keep your lines and increase their values.' : 'Reroll for a better overall score. Some individual stats may decrease.'}</p>
    {entry.minimum_settle && <>
      <p><strong>Minimum to settle for{entry.soul_steps?.includes('tier_up') ? ' after tier-up' : ''}</strong></p>
      <p>One qualifying three-line example:</p>
      <ol className="pl-5">{entry.minimum_settle.lines.map((line, index) => <li key={index}>
        {(effectLabels[line.effect] ?? line.effect.replaceAll('_', ' ')).replace(/ %$/, '')} +{number.format(line.value)}{line.effect.endsWith('_PCT') ? '%' : ''}
      </li>)}</ol>
      <p>Keep this combination or any roll with an equal or higher total score. No single line is required; costs include rolling for any qualifying combination.</p>
    </>}
    {costs.length > 0 && <><p><strong>Average cost breakdown</strong></p><ul className="m-0 list-none p-0">
      {costs.map(([label, cost]) => <li key={label} className="flex justify-between gap-3 py-1"><span>{label}</span><span className="whitespace-nowrap">{mesos.format(cost)} mesos</span></li>)}
    </ul></>}
    {materials.length > 0 && <p><strong>Average Ethers:</strong> {materials.map(([level, count]) => `${number.format(count)} × level ${level}`).join(' · ')}</p>}
    {gains.length > 0 && <>
      <p><strong>{retainsLines ? 'Stat gains' : 'Average gains over your current lines'}</strong></p>
      {!retainsLines && <p>These are average stat changes, not roll odds or a predicted set of lines.</p>}
      <ul className="m-0 list-none p-0">{gains.map(([effect, gain]) => <li key={effect} className="flex justify-between gap-3 py-1">
        <span>{(effectLabels[effect] ?? effect.replaceAll('_', ' ')).replace(/ %$/, '')}</span>
        <span className="whitespace-nowrap">{gain > 0 ? '+' : ''}{number.format(gain)}{effect.endsWith('_PCT') ? '%' : ''}</span>
      </li>)}</ul>
      <p>Only stats counted by your score weights are shown.</p>
    </>}
    <p>Costs are averages using KMS rates. Rerolls assume the target rank stays unchanged. Choose one plan and recalculate after your actual results.</p>
  </>
}
