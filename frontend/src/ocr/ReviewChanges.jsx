import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ContentCard } from '../ui/layout'
import { PrimaryButton, SecondaryButton, SelectField } from '../ui/controls'
import EquipmentIcon from '../components/EquipmentIcon'
import { FLAME_LABELS, POTENTIAL_LABELS, formatFlameTotals } from '../data/equipmentLines'
import { applyImportChanges, previewImportChanges, refreshImportReview } from './importChanges'
import './review-changes.css'

export function ImportSteps({ summary = false, step = 2 }) {
  return <ol aria-label="Screenshot import steps" className="ocr-import-steps">
    {['Upload', 'Recognize', 'Review recognition', 'Review Changes', 'Apply to draft', 'Save equips'].map((label, index) =>
      <li key={label} aria-current={index === (summary ? 3 : step) ? 'step' : undefined}>
        {index + 1}. {label}
      </li>)}
  </ol>
}

const formatPotential = line => line ? `${POTENTIAL_LABELS[line.effect] ?? line.effect}: ${line.value}${line.effect === 'COOLDOWN_SEC' ? ' sec' : '%'}` : 'None'
const statusColor = status => ({ added: 'var(--success-ink)', modified: 'var(--warning-ink)', removed: 'var(--danger-ink)' })[status] ?? 'var(--text-secondary)'
function ValueRow({ label, value, format = value => value == null ? 'None' : String(value) }) {
  return <tr>
    <th scope="row" className="p-2 text-left font-normal">{label}<strong className="block text-xs" style={{ color: statusColor(value.status) }}>{value.status}</strong></th>
    <td className="p-2 align-top break-words">{format(value.before)}</td>
    <td className="p-2 align-top break-words">{format(value.after)}</td>
  </tr>
}

function EquipmentChange({ row, onSelect, replacementApproved, onReplacement }) {
  const totals = item => {
    if (!item?.currentFlames?.length) return 'None'
    if (item.id !== row.flameOptions?.equipmentId) return 'Unavailable'
    return formatFlameTotals({ status: 'accepted', value: item.currentFlames }, row.flameOptions) ?? 'Unavailable'
  }
  return <ContentCard className="ocr-change-card min-w-0 p-3">
    <div className="flex flex-wrap items-center gap-2">
      {onSelect && <label className="flex items-center gap-2">
        <input type="checkbox" checked={row.selected} disabled={!row.eligible} onChange={event => onSelect(event.target.checked)} />
        Select {row.slot ?? (row.label || 'unresolved equipment')}
      </label>}
      <strong>{row.slot ?? 'Unresolved destination'} · {row.kind}</strong>
      {!row.eligible && onSelect && <span>Not confirmed — return to recognition review.</span>}
    </div>
    <details>
      <summary className="cursor-pointer py-2">{row.after?.name ?? row.before?.name ?? row.label} — {row.attention ? 'Requires attention' : 'View changes'}</summary>
      <div className="grid grid-cols-2 gap-3 py-2">
        <div><strong>Current</strong><div className="flex flex-wrap items-center gap-2"><EquipmentIcon item={row.before} /><span>{row.before?.name ?? 'Empty slot'}</span></div></div>
        <div><strong>After Import</strong><div className="flex flex-wrap items-center gap-2"><EquipmentIcon item={row.after} /><span>{row.after?.name ?? 'Empty slot'}</span></div></div>
      </div>
      <table className="w-full table-fixed text-sm">
        <caption className="text-left">Enhancement changes for {row.slot ?? row.label}</caption>
        <thead><tr><th scope="col" className="p-2 text-left">Field / change</th><th scope="col" className="p-2 text-left">Current</th><th scope="col" className="p-2 text-left">After Import</th></tr></thead>
        <tbody>
          <ValueRow label="Star Force" value={row.stars} />
          {row.transcendence && <ValueRow label="Destiny Transcendence" value={row.transcendence}
            format={value => value == null ? 'None' : value === 2 ? 'Second (Part 2)' : 'First (Part 1)'} />}
          {row.flames.length ? row.flames.map(line => <ValueRow key={line.option} label={`Flame: ${FLAME_LABELS[line.option] ?? line.option}`} value={line} format={value => value == null ? 'None' : `Tier ${value}`} />)
            : <ValueRow label="Flames" value={{ before: null, after: null, status: 'unchanged' }} />}
          <tr>
            <th scope="row" className="p-2 text-left font-normal">Combined flame stats</th>
            <td className="p-2 align-top break-words">{totals(row.before)}</td>
            <td className="p-2 align-top break-words">{totals(row.after)}</td>
          </tr>
          {row.potentials.length ? row.potentials.map(line => <ValueRow key={line.position} label={`Potential line ${line.position}`} value={line} format={formatPotential} />)
            : <ValueRow label="Potential" value={{ before: null, after: null, status: 'unchanged' }} />}
        </tbody>
      </table>
      {row.kind === 'replaced' && <p className="mw-help">Replacement equipment uses fresh defaults for omitted enhancements and upgrade settings.</p>}
      {row.fields?.map(field => <p key={field.name} className="mw-help"><strong>{field.name}: {field.status}.</strong> {field.disposition}{field.reason ? ` (${field.reason.replaceAll('-', ' ')})` : ''}</p>)}
      {row.reason && <p role="status">{row.reason}</p>}
      {row.selected && row.kind === 'replaced' && !row.replacementConfirmed && <label className="flex gap-2 py-2">
        <input type="checkbox" checked={replacementApproved} onChange={event => onReplacement(event.target.checked)} />
        I confirm replacing {row.before.name} with {row.after.name} in {row.slot}.
      </label>}
    </details>
  </ContentCard>
}

export default function ReviewChanges({ review: initialReview, profile, onBack, onCancel, onApply }) {
  const [review, setReview] = useState(initialReview)
  const [selected, setSelected] = useState(() => initialReview.entries.filter(entry => entry.accepted).map(entry => entry.id))
  const [removals, setRemovals] = useState([]), [replacements, setReplacements] = useState([])
  const [filter, setFilter] = useState('all'), [error, setError] = useState('')
  const heading = useRef(null), latest = useRef(profile), applied = useRef(false)
  const [applying, setApplying] = useState(false)
  useLayoutEffect(() => { latest.current = profile }, [profile])
  useLayoutEffect(() => { heading.current?.focus() }, [])
  const stale = review.baseline !== profile
  const preview = useMemo(() => previewImportChanges(review, selected, { removals, replacements }), [review, selected, removals, replacements])
  const toggle = (setter, value, checked) => setter(current => checked ? [...new Set([...current, value])] : current.filter(entry => entry !== value))
  const visible = preview.rows.filter(row => filter === 'all' || (filter === 'changed' ? row.selected && !['unchanged', 'unresolved'].includes(row.kind) : row.attention))
  function refresh() {
    try { setReview(refreshImportReview(review, latest.current)); setRemovals([]); setReplacements([]); setError('') }
    catch (failure) { setError(failure.message) }
  }
  return <ContentCard aria-label="Review Changes" className="ocr-changes">
    <h2 ref={heading} tabIndex={-1}>Review Changes</h2>
    <ImportSteps summary />
    <p>Applying updates the equipment setup draft. Nothing is saved until you click <strong>Save equips</strong>.</p>
    {stale && <div role="alert"><p>The setup draft changed. Refresh and review the updated comparison before applying.</p><SecondaryButton onClick={refresh}>Refresh changes</SecondaryButton></div>}
    <dl className="ocr-change-totals" aria-label="Import change totals">
      {Object.entries({ Recognized: preview.counts.recognized, New: preview.counts.added, Updated: preview.counts.updated, Replaced: preview.counts.replaced,
        Unchanged: preview.counts.unchanged, 'Excluded / unresolved fields': preview.counts.excluded, 'Conflict removals': preview.counts.removed }).map(([label, count]) =>
        <div key={label}><dt className="text-sm text-[var(--text-secondary)]">{label}</dt><dd className="font-semibold">{count}</dd></div>)}
    </dl>
    <p className="mw-help">Change counts describe selected imports. Excluded field counts also include unconfirmed screenshots.</p>
    <SelectField label="Show equipment changes" value={filter} onChange={event => setFilter(event.target.value)}>
      <option value="all">All equipment</option><option value="changed">Changed equipment</option><option value="attention">Requires attention</option>
    </SelectField>
    <div className="ocr-change-actions">
      <SecondaryButton onClick={() => setSelected(review.entries.filter(entry => entry.accepted).map(entry => entry.id))}>Select all eligible changes</SecondaryButton>
      <SecondaryButton onClick={() => setSelected([])}>Deselect all</SecondaryButton>
    </div>
    <div className="ocr-change-list">
      {visible.map(row => <EquipmentChange key={`${row.id}:${row.kind}`} row={row} onSelect={checked => toggle(setSelected, row.id, checked)}
        replacementApproved={replacements.includes(row.id)} onReplacement={checked => toggle(setReplacements, row.id, checked)} />)}
      {preview.removed.map(row => <div key={row.id} className="grid gap-2">
        <EquipmentChange row={row} />
        <label className="flex gap-2"><input type="checkbox" checked={removals.includes(row.slot)} onChange={event => toggle(setRemovals, row.slot, event.target.checked)} />
          I confirm removing {row.before?.name} from {row.slot} to resolve this conflict.</label>
      </div>)}
    </div>
    {!!preview.errors.length && <ul role="alert" className="list-disc pl-5">{preview.errors.map(message => <li key={message}>{message}</li>)}</ul>}
    {error && <p role="alert">{error}</p>}
    <div className="mw-actions ocr-change-actions">
      <SecondaryButton onClick={() => {
        const host = heading.current.closest('[aria-label="Import screenshot"], [aria-label="Batch screenshot import"]')
        onBack()
        requestAnimationFrame(() => [...(host?.querySelectorAll('h2') ?? [])].find(node => node.getClientRects().length)?.focus())
      }}>Back to Review</SecondaryButton>
      <SecondaryButton onClick={onCancel}>Cancel</SecondaryButton>
      <PrimaryButton disabled={applying || stale || !preview.canApply} onClick={() => {
        if (applied.current) return
        try {
          const text = applyImportChanges(review, latest.current, selected, { removals, replacements })
          applied.current = true; setApplying(true); onApply(text)
        } catch (failure) { applied.current = false; setApplying(false); setError(failure.message) }
      }}>Apply Selected Changes</PrimaryButton>
    </div>
  </ContentCard>
}
