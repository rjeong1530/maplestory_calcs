import EquipmentSoul from './EquipmentSoul'
import { LoadingPlaceholder } from '../ui/loading'
import { useEffect, useState } from 'react'
import { apiRequest } from '../api'
import { POTENTIAL_LABELS, FLAME_LABELS, sumFlameStats } from '../data/equipmentLines'
import { FLAME_SLOTS, potentialEquipmentType } from '../data/flameEquipment'
import { maxStarForceForEquipment, supportsStarForce, replacementCostForEquipment, isDestinyWeapon, minimumStarForceForEquipment, destinyTranscendencePatch, defaultStarForceForEquipment, enhancementModesForEquipment } from '../data/starforce'
import EquipmentLaddering from './EquipmentLaddering'
import StarForceEnhancementSettings from './StarForceEnhancementSettings'
import { isAstraSecondary } from '../data/laddering'

const emptyPotentialLine = () => ({ effect: '', value: '' })

export default function EquipmentAnalysis({ slot, item, offenseStat, onChange, onOpenApproaches, secondCopy = false, reviewOptions, potentialReadOnly = false }) {
  const [itemOptions, setItemOptions] = useState(null)
  const [optionsError, setOptionsError] = useState('')
  const [bossEquipment, setBossEquipment] = useState(
    item.config.boss_equipment ?? item.currentBossEquipment ?? false)

  const potentialType = potentialEquipmentType(slot, item)
  const supportsFlames = FLAME_SLOTS.has(item.slot)
  const destiny = isDestinyWeapon(item)
  const reviewingDestiny = destiny && reviewOptions !== undefined
  const maximumStarForce = reviewingDestiny ? 25 : maxStarForceForEquipment(item)
  const minimumStarForce = reviewingDestiny ? 12 : minimumStarForceForEquipment(item)
  const fixedDestiny = destiny && item.destinyTranscendence !== 2 && !reviewingDestiny
  const canStarForce = supportsStarForce(item, slot)
  const currentStarForce = item.currentStarForce === ''
    ? '' : Math.min(item.currentStarForce ?? defaultStarForceForEquipment(item), maximumStarForce)
  const optionsKey = JSON.stringify([
    item.config.equipment_level, item.config.equipment_type, potentialType, supportsFlames,
    bossEquipment, item.config.base_weapon_offense,
  ])
  const availableOptions = reviewOptions !== undefined ? reviewOptions : itemOptions?.key === optionsKey ? itemOptions.data : null
  const potentialLines = item.currentPotential || []
  const flameLines = item.currentFlames || []
  const potentialValuesByLine = availableOptions?.potential.values_by_line || []
  const flameValues = availableOptions?.flame_values || []
  const flameTotals = sumFlameStats(flameLines, flameValues)
  const orderedFlameValues = Object.keys(FLAME_LABELS)
    .flatMap(option => flameValues.filter(row => row.option === option))

  useEffect(() => {
    if (reviewOptions !== undefined) return
    const controller = new AbortController()
    const params = new URLSearchParams({
      level: String(item.config.equipment_level),
      cube_type: 'black',
      boss_equipment: String(bossEquipment),
    })
    if (potentialType) params.set('potential_equipment_type', potentialType)
    if (supportsFlames) params.set('flame_equipment_type', item.config.equipment_type)
    if (item.config.equipment_type === 'weapon') {
      params.set('offense_stat', offenseStat)
      params.set('base_weapon_offense', String(item.config.base_weapon_offense))
    }

    const timer = setTimeout(() => {
      apiRequest(`/api/item-options?${params}`, { signal: controller.signal })
        .then(options => {
          setItemOptions({ key: optionsKey, data: options })
          setOptionsError('')
        })
        .catch(error => {
          if (!controller.signal.aborted) setOptionsError(error.message)
        })
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [item.config.equipment_level, item.config.equipment_type, potentialType,
    supportsFlames, bossEquipment, item.config.base_weapon_offense, offenseStat, optionsKey, reviewOptions])

  function updatePotential(index, patch) {
    const lines = Array.from({ length: 3 }, (_, lineIndex) =>
      potentialLines[lineIndex] || emptyPotentialLine())
    lines[index] = { ...lines[index], ...patch }
    onChange({ currentPotential: lines })
  }

  function updateBossEquipment(value) {
    setBossEquipment(value)
    onChange({ currentBossEquipment: value })
  }

  function updateStarForce(value) {
    if (value === '') {
      onChange({ currentStarForce: '' })
      return
    }
    const starForce = Number(value)
    if (Number.isInteger(starForce)) {
      onChange({ currentStarForce: Math.min(maximumStarForce, Math.max(minimumStarForce, starForce)) })
    }
  }

  function toggleFlame(option, stage) {
    const existingIndex = flameLines.findIndex(line => line.option === option)
    if (existingIndex >= 0 && Number(flameLines[existingIndex].stage) === stage) {
      onChange({ currentFlames: flameLines.filter((_, index) => index !== existingIndex) })
    } else if (existingIndex >= 0) {
      onChange({ currentFlames: flameLines.map((line, index) =>
        index === existingIndex ? { ...line, stage } : line) })
    } else if (flameLines.length < 4) {
      onChange({ currentFlames: [...flameLines, { option, stage }] })
    }
  }

  function flameValueText(values, option) {
    const formattedValues = values.map(({ value }) =>
      Number.isInteger(value) ? value : Number(value.toFixed(2)))
    const text = formattedValues.join(' + ')
    return option.endsWith('_PCT') || values.some(({ stat }) => stat.endsWith('_PCT'))
      ? `${text}%`
      : text
  }

  function formatFlameTotal(value) {
    return Number.isInteger(value) ? value : Number(value.toFixed(2))
  }

  return (
    <div className="equipment-analysis border-t border-solid border-t-outline py-3 px-0 @container
        @min-[640px]:[&_.equipment-analysis-sections]:grid-cols-2 @min-[640px]:[&_.equipment-analysis-sections]:gap-6
        [&_.equipment-approach-link]:inline-flex [&_.equipment-approach-link]:items-center
        [&_.equipment-approach-link]:justify-between [&_.equipment-approach-link]:gap-5
        [&_.equipment-approach-link]:max-w-full [&_.equipment-approach-link]:mb-3 [&_.equipment-approach-link]:py-2.75
        [&_.equipment-approach-link]:px-3.5 [&_.equipment-approach-link]:border
        [&_.equipment-approach-link]:border-solid [&_.equipment-approach-link]:border-[var(--border)]
        [&_.equipment-approach-link]:rounded-sm [&_.equipment-approach-link]:bg-[var(--surface-secondary)]
        [&_.equipment-approach-link]:text-[var(--success-ink)] [&_.equipment-approach-link]:text-[13px]
        [&_.equipment-approach-link]:font-semibold [&_.equipment-approach-link]:leading-[1.5]
        [&_.equipment-approach-link]:text-left
        [&_.equipment-approach-link]:[transition:background-color_150ms_ease,_border-color_150ms_ease]
        [&_.equipment-approach-link:hover:not(:disabled)]:bg-[var(--surface-selected)]
        [&_.equipment-approach-link:hover:not(:disabled)]:border-[var(--success-ink)]
        [&_label]:my-1.5
        [&_label]:mx-0">
      <div className="equipment-analysis-sections grid grid-cols-1 gap-3.5 [&_>_section]:min-w-0 [&_h4]:mt-0 [&_h4]:mx-0 [&_h4]:mb-3 [&_h4]:text-[14px]">
        {!secondCopy && reviewOptions === undefined && <EquipmentSoul item={item} onChange={onChange} />}
        <section className="current-potential-section equipment-summary-section [&_>_label]:gap-1.25 [&_>_label]:text-[11px] [&_select]:py-1.75 [&_select]:px-2">
          <div className="equipment-section-heading">
            <h4>Current Potential</h4>
            <span>{potentialLines.filter(line => line.effect && line.value !== '').length} lines configured</span>
          </div>
          {slot === 'hat' && !secondCopy && <>
            <label>Minimum cooldown reduction for upgrades
              <select value={item.minimumCooldownSeconds ?? 0}
                onChange={event => onChange({ minimumCooldownSeconds: Number(event.target.value) })}>
                {[0, 1, 2, 3, 4, 5, 6].map(seconds => <option key={seconds} value={seconds}>
                  {seconds ? `${seconds} seconds` : 'No minimum'}
                </option>)}
              </select>
            </label>
            {item.minimumCooldownSeconds > 0 && <p className="hint text-[12px] text-subtle mb-4.5">
              Upgrade rankings require at least {item.minimumCooldownSeconds}s cooldown reduction,
              reserving at least {Math.ceil(item.minimumCooldownSeconds / 2)} potential line(s) for cooldown.
              Rolls below this minimum never count as upgrades. This does not change your recorded current lines.
              Use Black cubes to keep your existing hat potential while searching; individual lines are not physically locked during cubing.
            </p>}
          </>}
          {optionsError ? <p className="error text-[var(--danger-ink)] bg-[var(--danger-bg)] p-3.5 rounded-sm [overflow-wrap:anywhere]" role="alert">{optionsError}</p>
            : !availableOptions ? <LoadingPlaceholder label={<>Loading potential options…</>} />
              : !availableOptions.potential.available ? (
                <p className="hint text-[12px] text-subtle mb-4.5">No potential chart is available for this equipment and level.</p>
              ) : (
                <div className="current-potential-lines">
                  {Array.from({ length: 3 }, (_, index) => {
                    const line = potentialLines[index] || emptyPotentialLine()
                    const lineOptions = potentialValuesByLine[index]?.values || {}
                    const effects = Object.keys(lineOptions)
                    const values = lineOptions[line.effect] || []
                    const lineValue = values.some(value => String(value) === String(line.value))
                      ? String(line.value) : ''
                    return (
                      <div className="current-stat-row" key={index}>
                        <span className="potential-line-number">Line {index + 1}</span>
                        <label className="potential-effect-control">
                          <span className="sr-only">Potential effect for line {index + 1}</span>
                          <select disabled={potentialReadOnly} value={line.effect} onChange={event => updatePotential(index, {
                            effect: event.target.value, value: '',
                          })}>
                            <option value="">Empty</option>
                            {effects.map(effect => (
                              <option key={effect} value={effect}>
                                {POTENTIAL_LABELS[effect] || effect}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="potential-value-control">
                          <span className="sr-only">Potential value for line {index + 1}</span>
                          <select value={lineValue} disabled={potentialReadOnly || !line.effect}
                            onChange={event => updatePotential(index, { value: event.target.value })}>
                            <option value="">Select</option>
                            {values.map(value => (
                              <option key={value} value={value}>{value}</option>
                            ))}
                          </select>
                        </label>
                      </div>
                    )
                  })}
                </div>
              )}
        </section>

      {canStarForce ? <section className="current-starforce-section flex flex-wrap items-start justify-between gap-y-3 gap-x-5 content-start
        [&_>_div:first-child]:basis-[100%] [&_.hint]:m-0 [&_.hint]:text-[11px]" aria-label="Current Star Force">
        <div className="equipment-section-heading">
          <h4>Current Star Force</h4>
          <span>{currentStarForce}★ / {maximumStarForce}★</span>
        </div>
        <div className="starforce-summary-grid">
          {destiny && !secondCopy && reviewOptions === undefined && <label className="current-starforce-control starforce-summary-card">Destiny Transcendence
            <select aria-label="Destiny Transcendence" value={item.destinyTranscendence ?? 1}
              onChange={event => onChange(destinyTranscendencePatch(item, Number(event.target.value)))}>
              <option value={1}>First — fixed 22 stars</option>
              <option value={2}>Second — enhance to 25 stars</option>
            </select>
            <small>{fixedDestiny ? 'Complete Liberation Part 2 to unlock enhancements.' : 'Newly transcended weapons start at 22. Enter 12–25 for restored or enhanced weapons.'}</small>
          </label>}
          <label className="current-starforce-control starforce-summary-card min-w-32.5 m-0">Current Stars
            <span className="current-starforce-input flex items-center gap-2 [&_input]:w-20 [&_input]:py-1.75 [&_input]:px-2
        [&_>_span]:text-subtle [&_>_span]:text-[12px] [&_>_span]:whitespace-nowrap">
              <input type="number" min={minimumStarForce} max={maximumStarForce} step="1" disabled={fixedDestiny}
                aria-label="Current Star Force"
                value={currentStarForce} onChange={event => updateStarForce(event.target.value)}
                onBlur={event => {
                  if (event.target.value === '') updateStarForce(String(minimumStarForce))
                }} />
              <span>★</span>
            </span>
          </label>
          {!secondCopy && <label className="current-starforce-control starforce-summary-card min-w-32.5 m-0">Upgrade Limit
            <span className="current-starforce-input flex items-center gap-2 [&_input]:w-20 [&_input]:py-1.75 [&_input]:px-2
        [&_>_span]:text-subtle [&_>_span]:text-[12px] [&_>_span]:whitespace-nowrap">
              <input type="number" min={minimumStarForce} max={maximumStarForce} step="1" disabled={fixedDestiny}
                aria-label="Maximum Star Force for upgrades"
                value={item.maxStarForce ?? maximumStarForce}
                onChange={event => {
                  const value = Number(event.target.value)
                  if (event.target.value !== '' && Number.isInteger(value)) {
                    onChange({ maxStarForce: Math.min(maximumStarForce, Math.max(minimumStarForce, value)) })
                  }
                }} />
              <span>★</span>
            </span>
            <small>Upgrade recommendations stop here.</small>
          </label>}
        </div>
        {!secondCopy && <>
        {canStarForce && !fixedDestiny && <details className="equipment-mode-details equipment-advanced-strategy basis-full
        [&_>_summary]:cursor-pointer [&_>_summary]:text-[var(--text-secondary)] [&_>_summary]:text-[13px] [&_>_summary]:font-semibold [&[open]_>_summary]:mb-3
        [&_>_summary:focus-visible]:outline-offset-[4px]">
          <summary><span aria-hidden="true">⚯</span> Per-star enhancement mode settings</summary>
          <p className="hint text-[12px] text-subtle mb-4.5">Star Force modes, safeguards, replacement costs, and second-copy laddering.</p>
          <div className="equipment-strategy-content">
            <section aria-labelledby={`enhancement-settings-${slot}`}>
              <h4 id={`enhancement-settings-${slot}`}>Enhancement modes & safeguards</h4>
              <StarForceEnhancementSettings maximumStarForce={maximumStarForce}
                modeByStar={enhancementModesForEquipment(item)} safeguardByStar={item.starForceSafeguards}
                onModeChange={(star, value) => onChange({ starForceModes: { ...enhancementModesForEquipment(item), [star]: Number(value) } })}
                onSafeguardChange={(star, value) => onChange({ starForceSafeguards: { ...item.starForceSafeguards, [star]: value } })} />
              <button type="button" className="equipment-approach-link [&_svg]:shrink-0" onClick={onOpenApproaches}>
                Compare Star Force approaches
                <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" className="fill-none">
                  <path d="M4 10h12m-5-5 5 5-5 5" className="stroke-current stroke-[1.6] [stroke-linecap:round] [stroke-linejoin:round]" />
                </svg>
              </button>
            </section>
            <section className="equipment-strategy-costs" aria-labelledby={`equipment-costs-${slot}`}>
              <h4 id={`equipment-costs-${slot}`}>Replacement costs, laddering & transfers</h4>
              <label className="current-starforce-control min-w-32.5 m-0">Replacement cost per boom (mesos)
                <input type="number" min="0" step="any"
                  value={replacementCostForEquipment(item, slot)}
                  onChange={event => {
                    const value = Number(event.target.value)
                    if (Number.isFinite(value) && value >= 0) onChange({ replacementCostMesos: value })
                  }} />
                <small>Astra secondaries default to 1 billion mesos; second-Transcendence Destiny weapons default to 10 billion. You can override this.</small>
              </label>
              {item.config.equipment_type === 'weapon' && <label className="current-starforce-control">Scrolling ATT/MATT for Star Force
                <input aria-label="Scrolling weapon offense" type="number" min="0" max="100000" step="1" value={item.scrollingWeaponOffense ?? 0}
                  onChange={event => { const value = Number(event.target.value); if (Number.isInteger(value) && value >= 0 && value <= 100000) onChange({ scrollingWeaponOffense: value }) }} />
                <small>Use 0 for Heroic. Excludes flames, potentials, souls and external bonuses.</small>
              </label>}
              {isAstraSecondary(item, slot)
                ? <p className="hint text-[12px] text-subtle mb-4.5">Astra secondaries cannot be laddered.</p>
                : <EquipmentLaddering item={item} cap={maximumStarForce} onChange={onChange} />}
            </section>
          </div>
        </details>}
        </>}
      </section> : <p className="hint text-[12px] text-subtle mb-4.5">Starforce is not supported for this equipment.</p>}

        <section className="col-span-full border-t border-outline pt-4">
          <h4>Current flames</h4>
          {!supportsFlames ? <p className="hint text-[12px] text-subtle mb-4.5">Flames are not supported for this slot.</p>
            : optionsError ? <p className="error text-[var(--danger-ink)] bg-[var(--danger-bg)] p-3.5 rounded-sm [overflow-wrap:anywhere]" role="alert">{optionsError}</p>
              : !availableOptions ? <LoadingPlaceholder label={<>Loading flame options…</>} />
                : (
                  <>
                    {item.needsFlameType && !secondCopy && <label className="flame-checkbox flex-row items-center gap-2 mt-4.5 [&_input]:w-4 [&_input]:h-4 [&_input]:accent-accent [&_input]:m-0">
                        <input type="checkbox" checked={bossEquipment}
                          onChange={event => updateBossEquipment(event.target.checked)} />
                        Boss / special equipment
                      </label>}
                    <div className="flame-tier-ranges flex flex-wrap gap-1.5 my-3 mx-0 [&_span]:border [&_span]:border-solid [&_span]:border-outline
        [&_span]:rounded-[999px] [&_span]:py-1 [&_span]:px-2 [&_span]:text-[var(--text-secondary)] [&_span]:text-[10px]">
                      {Object.entries(availableOptions.flame_tier_ranges).map(([type, [min, max]]) => (
                        <span key={type}>{type}: Tiers {min}–{max}</span>
                      ))}
                    </div>
                    <p className="hint text-[12px] text-subtle mb-4.5">Select up to four cells to record this item's current flame lines.</p>
                    <div className="max-w-full">
                      <table className="flame-values-table table-fixed mt-3 mx-0 mb-0 text-[11px] [&_th]:py-1.25 [&_th]:px-0.5 [&_th]:whitespace-normal
        [&_th]:[overflow-wrap:anywhere] [&_th]:text-center [&_td]:py-1.25 [&_td]:px-0.5 [&_td]:whitespace-normal
        [&_td]:[overflow-wrap:anywhere] [&_td]:text-center [&_th:first-child]:w-[24%] [&_th:first-child]:text-left">
                        <thead>
                          <tr>
                            <th scope="col">Flame option</th>
                            {availableOptions.flame_stages.map(stage => (
                              <th scope="col" key={stage}>Tier {stage}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {orderedFlameValues.map(row => (
                              <tr key={row.option}>
                                <th scope="row">{FLAME_LABELS[row.option] || row.option}</th>
                                {availableOptions.flame_stages.map(stage => {
                                  const stageValue = row.values.find(value => value.stage === stage)
                                  const isSelected = flameLines.some(line =>
                                    line.option === row.option && Number(line.stage) === stage)
                                  return (
                                    <td key={stage}>
                                      {stageValue ? <button type="button"
                                        className="flame-value-cell w-full min-w-0 py-1.75 px-0.5 whitespace-normal [overflow-wrap:anywhere] border-transparent text-[11px] tabular-nums [&[aria-pressed='true']]:text-[var(--surface-secondary)] [&[aria-pressed='true']]:border-accent [&[aria-pressed='true']]:bg-accent [&:disabled]:opacity-40"
                                        aria-pressed={isSelected}
                                        aria-label={`${FLAME_LABELS[row.option] || row.option}, tier ${stage}: ${flameValueText(stageValue.values, row.option)}`}
                                        disabled={!isSelected && flameLines.length >= 4
                                          && !flameLines.some(line => line.option === row.option)}
                                        onClick={() => toggleFlame(row.option, stage)}>
                                        {flameValueText(stageValue.values, row.option)}
                                      </button> : '—'}
                                    </td>
                                  )
                                })}
                              </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="current-flame-totals mt-3.5 py-2.5 px-3 border border-solid [&_h5]:mt-0 [&_h5]:mx-0 [&_h5]:mb-2 [&_h5]:text-subtle [&_h5]:text-[11px] [&_h5]:uppercase [&_h5]:tracking-[0.04em] [&_ul]:flex [&_ul]:flex-wrap [&_ul]:gap-1.5 [&_ul]:list-none [&_ul]:m-0 [&_ul]:p-0 [&_li]:flex [&_li]:gap-1.5 [&_li]:items-center [&_li]:border [&_li]:border-solid [&_li]:border-outline [&_li]:rounded-[999px] [&_li]:py-1 [&_li]:px-2 [&_li]:text-[var(--text-secondary)] [&_li]:text-[11px] [&_li_strong]:text-accent [&_li_strong]:tabular-nums [&_.hint]:m-0 [&_.hint]:text-[11px]" aria-live="polite">
                      <h5>Selected flame totals</h5>
                      {Object.keys(flameTotals).length
                        ? <ul>
                            {Object.entries(flameTotals).map(([stat, value]) => (
                              <li key={stat}>
                                <span>{FLAME_LABELS[stat] || stat}</span>
                                <strong>{formatFlameTotal(value)}
                                  {stat.endsWith('_PCT') ? '%' : ''}
                                </strong>
                              </li>
                            ))}
                          </ul>
                        : <p className="hint text-[12px] text-subtle mb-4.5">Select flame values to see their combined totals.</p>}
                    </div>
                  </>
                )}
        </section>
      </div>

    </div>
  )
}
