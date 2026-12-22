import { useEffect, useMemo, useRef, useState } from 'react'
import { ContentCard } from '../ui/layout'
import { InputField, PrimaryButton, SecondaryButton, SelectField } from '../ui/controls'
import EquipmentAnalysis from '../components/EquipmentAnalysis'
import EquipmentIcon from '../components/EquipmentIcon'
import { reviewEquipmentChoices, reviewDestinations, equipmentIssue } from './reviewEquipment'
import { CLASS_STATS } from '../data/classStats'
import { createBatchSession, batchRequirements, BATCH_LIMITS } from './batchSession'
import { bindOcrLifecycle } from './lifecycle'
import { SCREENSHOT_ACCEPT } from './screenshot'
import ReviewChanges from './ReviewChanges'
import { batchReviewState, batchFieldValue, batchFlameTotals, batchFieldLabels as labels } from './batchReview'
import './batch-review.css'

function FlameTotals({ field, options }) {
  const totals = batchFlameTotals(field, options)
  return totals && <div className="ocr-flame-totals"><strong>Flame totals: {totals}</strong>
    {field.status === 'partial' && <span> (recognized lines only)</span>}</div>
}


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
  useEffect(() => {
    if (!selected) return
    const heading = host.current?.querySelector('.ocr-review-editor legend')
    heading?.focus()
    heading?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  const row = rows.find(item => item.id === selected)
  const candidate = row?.candidate, match = candidate?.fields.equipment.value
  const destinations = reviewDestinations(candidate, choices)
  const needs = candidate ? batchRequirements(candidate, row.fields, equipment, row.partialFlames) : null
  const options = row?.snapshots
  const data = options ? { potential: { available: false }, flame_tier_ranges: {}, flame_stages: [], flame_values: [], ...options.flame?.data, ...options.potential?.data } : null
  const canPotential = candidate?.fields.potential.details.rank === 'legendary' && candidate.fields.potential.status !== 'unsupported'
  const item = match ? { ...match.item, currentStarForce: candidate.fields.starForce.value ?? '', currentFlames: candidate.fields.flames.value ?? [],
    ...(candidate.fields.starForce.details.updates?.destinyTranscendence ? { destinyTranscendence: 2 } : {}),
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
      if (!queue.closed) {
        setMessage(result.duplicates.length ? `Skipped identical files: ${result.duplicates.join(', ')}` : '')
        await queue.process()
      }
    })
  }
  function close() { owner.current?.close(); onClose() }
  const dirty = Object.keys(patch).length > 0
  const states = rows.map(entry => batchReviewState(entry, rows, equipment, equipmentClass))
  const ready = states.filter(state => state.ready).length
  const pending = rows.some(entry => ['queued', 'cancelled', 'recognizing'].includes(entry.status))
  const completed = rows.filter(entry => !['queued', 'cancelled', 'recognizing'].includes(entry.status)).length
  const conflicts = rows.filter(other => other.id !== selected && match && other.candidate?.fields.equipment.value?.slot === match.slot)
  return <section ref={host} aria-label="Batch screenshot import" className="ocr-batch grid gap-4 min-w-0" onKeyDown={event => { if (event.key === 'Escape') close() }}
    onPaste={event => {
      const files = Array.from(event.clipboardData.files)
      if (!files.length || summary) return
      event.preventDefault()
      if (busy || dirty) {
        setMessage(busy ? 'Wait for screenshot reading to finish, then paste again.' : 'Validate or discard your edits before pasting another screenshot.')
        return
      }
      receive(files)
    }}>
    {summary && <ReviewChanges review={summary} profile={profile} onBack={() => setSummary(null)} onCancel={close}
      onApply={text => { onImport(text); close() }} />}
    <div className={summary ? 'hidden' : 'contents'} inert={Boolean(summary)}><ContentCard className="grid gap-4 min-w-0">
      <h2 tabIndex={-1}>Import multiple screenshots</h2>
      <p className="mw-help">Add your screenshots. We will read the whole batch, then you can check the results and confirm changes together. Nothing is saved until Save equips.</p>
      <div onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy' }} onDrop={event => {
        event.preventDefault(); if (!busy && !dirty) receive(Array.from(event.dataTransfer.files))
      }}>
        <SecondaryButton aria-label="Batch screenshot paste area" disabled={busy || dirty}
          onClick={event => event.currentTarget.focus()}>
          Click here, then press Ctrl+V (⌘V on Mac) to add screenshots
        </SecondaryButton>
        <InputField label="Equipment screenshots" type="file" multiple accept={SCREENSHOT_ACCEPT} disabled={busy || dirty}
          hint={`Paste, choose or drop up to ${BATCH_LIMITS.files} PNG/JPEG screenshots, 48 MiB total and 12 MiB per file. Copy the image itself, not its file path. Images stay in this browser.`}
          onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) receive(files) }} />
      </div>
      {rows.length > 0 && <div className="ocr-batch-progress" role="status" aria-live="polite">
        <strong>{pending ? `${busy ? 'Reading screenshots' : 'Reading paused'}: ${completed} of ${rows.length} complete` : `${ready} of ${rows.length} ready to import`}</strong>
        {pending && <progress aria-label="Batch reading progress" max={rows.length} value={completed} />}
        {!pending && ready < rows.length && <p className="mw-help">Check the items marked below, or remove them to continue with the rest.</p>}
      </div>}
      <div className="mw-actions flex flex-wrap gap-2">
        {!busy && pending && <SecondaryButton disabled={dirty} onClick={() => void run(queue => queue.process())}>Resume reading screenshots</SecondaryButton>}
        {busy && <SecondaryButton onClick={() => owner.current.cancel()}>Cancel processing</SecondaryButton>}
        {rows.length > 0 && <PrimaryButton disabled={busy || dirty || pending || ready !== rows.length} onClick={() => void run(async queue => {
          const review = await queue.prepareSummary(profile, { all: true })
          if (!queue.closed) setSummary(review)
        })}>Review Changes</PrimaryButton>}
      </div>
      <ul aria-label="Screenshot queue" className="ocr-queue">
        {rows.map((entry, index) => {
          const detected = entry.candidate?.fields.equipment.value
          return <li key={entry.id} className="ocr-queue-item">
            <div className="ocr-item-heading">
              {detected && <EquipmentIcon item={detected.item} />}
              <div className="ocr-item-title"><strong>{detected?.item.name ?? entry.name}</strong>
                {detected && <small>{detected.slot} / {entry.name}</small>}</div>
              <span className="ocr-item-state" data-ready={states[index].ready}>{states[index].label}</span>
            </div>
            {detected && <dl className="ocr-stat-list">{Object.entries(labels).map(([key, label]) => <div key={key}>
              <dt>{label}</dt><dd>{entry.fields.includes(key) ? batchFieldValue(key, entry.candidate.fields[key]) : 'Excluded from import'}
                {key === 'flames' && entry.fields.includes(key) && <FlameTotals field={entry.candidate.fields.flames} options={entry.snapshots?.flame?.data} />}
              </dd>
            </div>)}</dl>}
            {entry.error && <p role="alert">{entry.error}</p>}
            {!busy && !pending && <div className="flex flex-wrap gap-2">
              <SecondaryButton disabled={dirty} aria-label={`Review ${entry.name}`} onClick={() => {
                setSelected(entry.id); setPatch({}); setError(''); if (canvas.current) canvas.current.width = canvas.current.height = 0
              }}>{states[index].ready ? 'Edit details' : 'Fix this item'}</SecondaryButton>
              <SecondaryButton disabled={dirty} aria-label={`Retry ${entry.name}`} onClick={() => void run(queue => queue.process([entry.id]))}>Retry</SecondaryButton>
              <SecondaryButton aria-label={`Remove ${entry.name}`} onClick={() => void run(async queue => {
                queue.remove(entry.id); if (selected === entry.id) { setSelected(null); setPatch({}) }
              })}>Remove</SecondaryButton>
            </div>}
          </li>
        })}
      </ul>
      {row && !pending && <fieldset disabled={busy} className="ocr-review-editor grid gap-3 min-w-0">
        <legend tabIndex={-1}>Review {row.name}</legend>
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
          {!match && <p role="status">{equipmentIssue(candidate.fields.equipment.reason, equipmentClass)} {destinations.length ? 'Choose a ring or pendant position to continue.' : 'Choose supported equipment to continue.'}</p>}
          {!!conflicts.length && <p role="alert">Destination conflict: {conflicts.map(other => other.name).join(', ')} also targets {match.slot}. Choose another position or remove a duplicate before continuing.</p>}
          {match && <div className="flex items-center gap-2"><EquipmentIcon item={match.item} /><strong>{match.item.name}</strong></div>}
          {match && Object.entries(labels).map(([key, label]) => <div key={key} className="ocr-field-choice">
            <label className="ocr-check"><input type="checkbox" disabled={candidate.fields[key].status === 'unsupported'} checked={row.fields.includes(key) && candidate.fields[key].status !== 'unsupported'} onChange={event => owner.current.consent(row.id, { fields: event.target.checked ? [...row.fields, key] : row.fields.filter(field => field !== key) })} /><span>Import {label}</span></label>
            <p>{batchFieldValue(key, candidate.fields[key])}</p>
          </div>)}
          {item && <EquipmentAnalysis key={`${row.id}:${match.id}`} slot={match.slot} item={item} offenseStat={CLASS_STATS[equipmentClass].offense}
            secondCopy reviewOptions={data} potentialReadOnly={!canPotential} onChange={changes => {
              setPatch(previous => ({ ...previous, ...changes })); owner.current.consent(row.id, { incomplete: false, partialFlames: false })
            }} />}
          {match && (needs?.incomplete || row.needsPartial) && <label className="ocr-check"><input type="checkbox" checked={row.incomplete} onChange={event => owner.current.consent(row.id, { incomplete: event.target.checked })} /> I confirm an incomplete enhancement import; omitted fields stay unchanged for the same equipment.</label>}
          {match && row.needsPartial && <label className="ocr-check"><input type="checkbox" checked={row.partialFlames} onChange={event => owner.current.consent(row.id, { partialFlames: event.target.checked })} /> I explicitly accept only the valid flame lines.</label>}
          <p className="mw-help">Unsupported fields are excluded. Replacements use default values for omitted fields. Review Changes shows the final comparison before you apply anything.</p>
          <div className="mw-actions flex flex-wrap gap-2">
            <SecondaryButton disabled={!dirty} onClick={() => void run(async queue => { await queue.edit(row.id, patch); if (!queue.closed) setPatch({}) })}>Validate batch corrections</SecondaryButton>
            <SecondaryButton disabled={!dirty} onClick={() => setPatch({})}>Discard review edits</SecondaryButton>
            <SecondaryButton disabled={dirty} onClick={() => { setSelected(null); if (canvas.current) canvas.current.width = canvas.current.height = 0 }}>Done editing</SecondaryButton>
          </div>
        </>}
      </fieldset>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert" className="mw-field-error">{error}</p>}
      <SecondaryButton onClick={close}>Cancel batch import</SecondaryButton>
    </ContentCard></div>
  </section>
}
