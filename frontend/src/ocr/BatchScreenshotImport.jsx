import { useEffect, useMemo, useRef, useState } from 'react'
import { ContentCard } from '../ui/layout'
import { InputField, PrimaryButton, SecondaryButton, SelectField } from '../ui/controls'
import EquipmentAnalysis from '../components/EquipmentAnalysis'
import EquipmentIcon from '../components/EquipmentIcon'
import { reviewEquipmentChoices, reviewDestinations } from './reviewEquipment'
import { CLASS_STATS } from '../data/classStats'
import { createBatchSession, batchRequirements, BATCH_LIMITS } from './batchSession'
import { bindOcrLifecycle } from './lifecycle'
import { SCREENSHOT_ACCEPT } from './screenshot'
import ReviewChanges, { ImportSteps } from './ReviewChanges'

const labels = { starForce: 'Star Force', flames: 'Flames', potential: 'Potential' }

export default function BatchScreenshotImport({ open, active, equipmentClass, equipment, profile, onImport, onClose }) {
  const choices = useMemo(() => reviewEquipmentChoices(equipmentClass), [equipmentClass])
  const host = useRef(null), canvas = useRef(null), owner = useRef(null), closeRef = useRef(onClose)
  const [rows, setRows] = useState([]), [busy, setBusy] = useState(false), [selected, setSelected] = useState(null)
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [patch, setPatch] = useState({})
  const [summary, setSummary] = useState(null)
  useEffect(() => { closeRef.current = onClose }, [onClose])
  useEffect(() => {
    let mounted = true
    const queue = createBatchSession({ equipmentClass, onChange: () => {
      if (mounted) { setRows(queue.snapshot({ immutable: true })); setBusy(queue.busy) }
    } })
    owner.current = queue
    host.current.querySelector('h2')?.focus()
    const dispose = bindOcrLifecycle({ close() { queue.close(); if (mounted) closeRef.current() } }, host.current)
    return () => { mounted = false; queue.close(); dispose(); if (owner.current === queue) owner.current = null }
  }, [equipmentClass])
  useEffect(() => { if (!open || !active) { owner.current?.close(); closeRef.current() } }, [open, active])
  const row = rows.find(item => item.id === selected)
  const candidate = row?.candidate, match = candidate?.fields.equipment.value
  const destinations = reviewDestinations(candidate, choices)
  const needs = candidate ? batchRequirements(candidate, row.fields, equipment, row.partialFlames) : null
  const options = row?.snapshots
  const data = options ? { potential: { available: false }, flame_tier_ranges: {}, flame_stages: [], flame_values: [], ...options.flame?.data, ...options.potential?.data } : null
  const canPotential = candidate?.fields.potential.details.rank === 'legendary' && candidate.fields.potential.status !== 'unsupported'
  const item = match ? { ...match.item, currentStarForce: candidate.fields.starForce.value ?? '', currentFlames: candidate.fields.flames.value ?? [],
    currentPotential: candidate.fields.potential.details.lines.map(line => ({ effect: line.effect ?? '', value: line.value ?? '' })), ...patch } : null
  async function run(work) {
    const queue = owner.current
    setError(''); setMessage('')
    try { await work(queue) }
    catch (failure) { if (owner.current === queue && !queue.closed && failure.name !== 'AbortError') setError(failure.message) }
  }
  function receive(files) {
    void run(async queue => {
      const result = await queue.add(files)
      if (!queue.closed) setMessage(`${result.added} screenshots added.${result.duplicates.length ? ` Skipped identical files: ${result.duplicates.join(', ')}` : ''}`)
    })
  }
  function close() { owner.current?.close(); onClose() }
  const dirty = Object.keys(patch).length > 0
  const conflicts = rows.filter(other => other.id !== selected && match && other.candidate?.fields.equipment.value?.slot === match.slot)
  return <section ref={host} aria-label="Batch screenshot import" className="grid gap-4 min-w-0" onKeyDown={event => { if (event.key === 'Escape') close() }}>
    {summary && <ReviewChanges review={summary} profile={profile} onBack={() => setSummary(null)} onCancel={close}
      onApply={text => { onImport(text); close() }} />}
    <div className={summary ? 'hidden' : 'contents'} inert={Boolean(summary)}><ContentCard className="grid gap-4 min-w-0">
      <h2 tabIndex={-1}>Import multiple screenshots</h2>
      <ImportSteps step={rows.some(entry => entry.status === 'recognizing') ? 1 : rows.some(entry => entry.candidate) ? 2 : 0} />
      <p className="mw-help">Process one image at a time, review each item, then apply confirmed items to the setup preview. Save equips saves the changes.</p>
      <div onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy' }} onDrop={event => {
        event.preventDefault(); if (!busy) receive(Array.from(event.dataTransfer.files))
      }}>
        <InputField label="Equipment screenshots" type="file" multiple accept={SCREENSHOT_ACCEPT} disabled={busy}
          hint={`Choose or drop up to ${BATCH_LIMITS.files} PNG/JPEG screenshots, 48 MiB total and 12 MiB per file. Images stay in this browser.`}
          onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) receive(files) }} />
      </div>
      <div className="mw-actions flex flex-wrap gap-2">
        <SecondaryButton disabled={busy || !rows.some(entry => ['queued', 'cancelled'].includes(entry.status)) || dirty} onClick={() => void run(queue => queue.process())}>Process queued screenshots</SecondaryButton>
        {busy && <SecondaryButton onClick={() => owner.current.cancel()}>Cancel processing</SecondaryButton>}
        <SecondaryButton disabled={busy || !rows.length || dirty} onClick={() => void run(queue => queue.confirm(rows.map(entry => entry.id), profile))}>Confirm all screenshots</SecondaryButton>
        <PrimaryButton disabled={busy || dirty || !rows.some(entry => entry.confirmed)} onClick={() => void run(async queue => {
          const review = await queue.prepareSummary(profile)
          if (queue.closed) return
          setSummary(review)
        })}>Review Changes</PrimaryButton>
      </div>
      <ul aria-label="Screenshot queue" className="grid gap-2 min-w-0">
        {rows.map(entry => <li key={entry.id} className="grid gap-1 min-w-0">
          <strong className="break-all">{entry.name}</strong>
          <span>{entry.confirmed ? 'Confirmed' : entry.status} {entry.candidate?.fields.equipment.value?.slot ?? ''}</span>
          {entry.status === 'recognizing' && <div role="status">{entry.progress?.status ?? 'Reading image'}<progress aria-label={`Progress for ${entry.name}`} max={1} value={entry.progress?.progress ?? 0} /></div>}
          {entry.error && <p role="alert">{entry.error}</p>}
          <div className="flex flex-wrap gap-2">
            <SecondaryButton disabled={busy || dirty} onClick={() => { setSelected(entry.id); setPatch({}); setError(''); if (canvas.current) canvas.current.width = canvas.current.height = 0 }}>Review {entry.name}</SecondaryButton>
            <SecondaryButton disabled={busy || dirty} onClick={() => void run(queue => queue.process([entry.id]))}>Retry {entry.name}</SecondaryButton>
            <SecondaryButton disabled={busy && entry.status !== 'recognizing'} onClick={() => void run(async queue => {
              queue.remove(entry.id); if (selected === entry.id) { setSelected(null); setPatch({}) }
            })}>Remove {entry.name}</SecondaryButton>
          </div>
        </li>)}
      </ul>
      {row && <fieldset disabled={busy} className="grid gap-3 min-w-0">
        <legend>Review {row.name}</legend>
        <SecondaryButton onClick={() => void run(queue => queue.preview(row.id, canvas.current))}>Show original screenshot</SecondaryButton>
        <canvas ref={canvas} width={0} height={0} aria-label="Batch screenshot preview" className="max-w-full h-auto" />
        {candidate && <>
          {destinations.length > 1 && <SelectField label="Batch destination slot" value={row.slot ?? ''} disabled={dirty} onChange={event => {
            const slot = event.target.value
            if (slot) void run(queue => queue.destination(row.id, slot))
          }}><option value="">Choose ring or pendant position</option>{destinations.map(slot => <option key={slot} value={slot}>{slot}</option>)}</SelectField>}
          <SelectField label="Batch matched equipment" value={match?.id ?? ''} disabled={dirty} onChange={event => {
            const choice = choices.find(entry => entry.item.id === Number(event.target.value))?.item
            if (choice) void run(queue => queue.destination(row.id, undefined, choice))
          }}><option value="">Choose supported equipment</option>{choices.map(({ item: choice }) => <option key={choice.id} value={choice.id}>{choice.name}</option>)}</SelectField>
          {!match && <p role="status">{candidate.fields.equipment.reason}. {destinations.length ? 'Choose a ring or pendant position to continue.' : 'Choose supported equipment to continue.'}</p>}
          {!!conflicts.length && <p role="alert">Destination conflict: {conflicts.map(other => other.name).join(', ')} also targets {match.slot}. Resolve before confirming these items together.</p>}
          {match && <div className="flex items-center gap-2"><EquipmentIcon item={match.item} /><strong>{match.item.name}</strong></div>}
          {Object.entries(candidate.fields).map(([key, field]) => <div key={key}>
            <strong>{labels[key] ?? 'Equipment'}: {field.status}</strong>{field.reason && <span> — {field.reason.replaceAll('-', ' ')}</span>}
            {key !== 'equipment' && <label className="flex gap-2"><input type="checkbox" checked={row.fields.includes(key)} onChange={event => owner.current.consent(row.id, { fields: event.target.checked ? [...row.fields, key] : row.fields.filter(field => field !== key) })} />Include {labels[key]} if valid</label>}
            <details><summary>Recognized evidence</summary>{field.evidence.rows.map((evidence, i) => <p key={i}>{evidence.text}</p>)}</details>
          </div>)}
          {item && <EquipmentAnalysis key={`${row.id}:${match.id}`} slot={match.slot} item={item} offenseStat={CLASS_STATS[equipmentClass].offense}
            secondCopy reviewOptions={data} potentialReadOnly={!canPotential} onChange={changes => {
              setPatch(previous => ({ ...previous, ...changes })); owner.current.consent(row.id, { incomplete: false, partialFlames: false })
            }} />}
          {needs?.replacement && <label><input type="checkbox" checked={row.replace} onChange={event => owner.current.consent(row.id, { replace: event.target.checked })} /> I confirm replacing the existing equipment in {match.slot}.</label>}
          {(needs?.incomplete || row.needsPartial) && <label><input type="checkbox" checked={row.incomplete} onChange={event => owner.current.consent(row.id, { incomplete: event.target.checked })} /> I confirm an incomplete enhancement import; omitted fields stay unchanged for the same equipment.</label>}
          {row.needsPartial && <label><input type="checkbox" checked={row.partialFlames} onChange={event => owner.current.consent(row.id, { partialFlames: event.target.checked })} /> I explicitly accept only the valid flame lines.</label>}
          <p className="mw-help">Unsupported fields are excluded. Replacements use default values for omitted fields. Review remains local until Apply confirmed screenshots.</p>
          <div className="mw-actions flex flex-wrap gap-2">
            <SecondaryButton disabled={!dirty} onClick={() => void run(async queue => { await queue.edit(row.id, patch); if (!queue.closed) setPatch({}) })}>Validate batch corrections</SecondaryButton>
            <SecondaryButton disabled={!dirty} onClick={() => setPatch({})}>Discard review edits</SecondaryButton>
            <PrimaryButton disabled={!match || dirty} onClick={() => void run(queue => queue.confirm([row.id], profile))}>Confirm this screenshot</PrimaryButton>
          </div>
        </>}
      </fieldset>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert" className="mw-field-error">{error}</p>}
      <SecondaryButton onClick={close}>Cancel batch import</SecondaryButton>
    </ContentCard></div>
  </section>
}
