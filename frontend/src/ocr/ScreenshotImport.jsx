import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { ContentCard } from '../ui/layout'
import { PrimaryButton, SecondaryButton, SelectField } from '../ui/controls'
import { useWorkshopMotion } from '../ui/motion'
import { reviewEquipmentChoices, reviewDestinations } from './reviewEquipment'
import { CLASS_STATS } from '../data/classStats'
import EquipmentAnalysis from '../components/EquipmentAnalysis'
import EquipmentIcon from '../components/EquipmentIcon'
import ScreenshotInput from './ScreenshotInput'
import { useOcrSession } from './useOcrSession'
import { bindOcrLifecycle } from './lifecycle'
import { createRecognitionPipeline } from './recognitionPipeline'
import { editorCorrections } from './importDraft'
import { createImportReview, importReviewEntry } from './importChanges'
import ReviewChanges, { ImportSteps } from './ReviewChanges'
import { tooltipPreprocessing } from './preprocess'
import BatchScreenshotImport from './BatchScreenshotImport'

const names = { equipment: 'Equipment', starForce: 'Star Force', flames: 'Flames', potential: 'Main Potential' }

export default function ScreenshotImport(props) {
  const [batch, setBatch] = useState(false)
  return batch ? <BatchScreenshotImport {...props} /> : <>
    <SingleScreenshotImport {...props} onBatch={() => setBatch(true)} />
  </>
}

function SingleScreenshotImport({ open, active, equipmentClass, profile, onImport, onClose, onBatch }) {
  const hostRef = useRef(null)
  const pipeline = useRef(null)
  const epoch = useRef(0)
  const closeRef = useRef(onClose)
  useEffect(() => { closeRef.current = onClose }, [onClose])
  const ocr = useOcrSession({ open, active, hostRef })
  const [image, setImage] = useState(null)
  const [candidate, setCandidate] = useState(null)
  const [snapshots, setSnapshots] = useState(null)
  const choices = useMemo(() => reviewEquipmentChoices(equipmentClass), [equipmentClass])
  const [patch, setPatch] = useState({})
  const [selectedFields, setSelectedFields] = useState(['starForce', 'flames', 'potential'])
  const [partial, setPartial] = useState(false)
  const [needsFlameConsent, setNeedsFlameConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(null)
  const [error, setError] = useState('')
  const [summary, setSummary] = useState(null)
  const { entrance, transition } = useWorkshopMotion()
  const stop = useCallback(() => { epoch.current++; pipeline.current?.close(); pipeline.current = null }, [])
  useEffect(() => {
    let unmounting = false
    hostRef.current.querySelector('h2')?.focus()
    const dispose = bindOcrLifecycle({ close() { stop(); if (!unmounting) closeRef.current() } }, hostRef.current)
    return () => { unmounting = true; stop(); dispose() }
  }, [stop])
  useEffect(() => { if (!open || !active) { stop(); closeRef.current() } }, [open, active, stop])

  function inputChanged(next) {
    stop(); setBusy(false); setImage(next); setCandidate(null); setSnapshots(null); setPatch({}); setProgress(null); setError(''); setPartial(false)
  }
  function owner() {
    if (!pipeline.current) pipeline.current = createRecognitionPipeline({ createOcr: () => ocr })
    return pipeline.current
  }
  async function run(work) {
    const token = ++epoch.current
    setBusy(true); setError('')
    try { await work(() => token === epoch.current) }
    catch (failure) { if (token === epoch.current && failure.name !== 'AbortError') setError(failure.message) }
    finally { if (token === epoch.current) setBusy(false) }
  }
  function recognize() {
    setCandidate(null); setPatch({}); setPartial(false)
    void run(async current => {
      const { width, height } = image.region
      await image.prepare?.()
      const result = await owner().recognize({ source: image.source, equipmentClass }, {
        preprocessing: { region: image.region, ...tooltipPreprocessing(width, height) }, reviewOptions: true,
        onProgress: value => { if (current()) setProgress(value) },
      })
      if (current()) { setSnapshots(owner().getOptions(result)); setCandidate(result); setNeedsFlameConsent(result.fields.flames.status === 'partial') }
    })
  }
  const matched = candidate?.fields.equipment.value
  const destinations = reviewDestinations(candidate, choices)
  const data = snapshots ? { potential: { available: false }, flame_tier_ranges: {}, flame_stages: [], flame_values: [],
    ...snapshots.flame?.data, ...snapshots.potential?.data } : null
  const canPotential = candidate?.fields.potential.details.rank === 'legendary' && candidate.fields.potential.status !== 'unsupported'
  const item = matched ? { ...matched.item, currentStarForce: candidate.fields.starForce.value ?? '',
    currentFlames: candidate.fields.flames.value ?? [],
    // Invalid rows remain in position, represented by empty editor controls plus evidence below.
    currentPotential: candidate.fields.potential.details.lines.map(line => ({ effect: line.effect ?? '', value: line.value ?? '' })), ...patch } : null
  const incomplete = needsFlameConsent || candidate?.fields.flames.status === 'partial'
    || (patch.currentFlames && patch.currentFlames.length < (candidate?.fields.flames.details.lines.length ?? 0))

  function changeIdentity(id) {
    const choice = choices.find(entry => entry.item.id === Number(id))?.item
    if (!choice) return
    void run(async current => {
      const result = await owner().revalidate(candidate, { slot: undefined, selectionId: choice.id,
        identity: { name: choice.name, level: null, type: null, requiredJob: null } }, { reviewOptions: true })
      if (current()) { setSnapshots(owner().getOptions(result)); setCandidate(result); setPatch({}); setPartial(false) }
    })
  }
  async function validate(current, confirm) {
    if (incomplete) setNeedsFlameConsent(true)
    const result = await owner().revalidate(candidate, editorCorrections(patch, snapshots), { reviewOptions: true, seeds: snapshots })
    if (!current()) return
    setSnapshots(owner().getOptions(result)); setCandidate(result); setPatch({})
    if (!confirm) return
    const accepted = await owner().accept(result, { fields: selectedFields, acceptPartialFlames: partial, seeds: owner().getOptions(result) })
    if (!current()) return
    setCandidate(accepted.candidate); setSnapshots(owner().getOptions(accepted.candidate))
    setSummary(createImportReview(profile, [importReviewEntry('single', accepted, accepted.candidate, { selectedFields })]))
    image.source.releaseImage(); ocr.cancel()
  }
  return <motion.section ref={hostRef} {...entrance} transition={transition} aria-label="Import screenshot" onKeyDown={event => {
    if (event.key === 'Escape') { stop(); onClose() }
  }}>
    {summary && <ReviewChanges review={summary} profile={profile} onBack={() => setSummary(null)}
      onCancel={() => { stop(); onClose() }} onApply={text => { onImport(text); stop(); onClose() }} />}
    <div className={summary ? 'hidden' : 'contents'} inert={Boolean(summary)}><ContentCard className="grid gap-4 min-w-0">
      <h2 tabIndex={-1}>Import screenshot</h2>
      <ImportSteps step={busy ? 1 : candidate ? 2 : 0} />
      <SecondaryButton onClick={onBatch}>Import multiple screenshots</SecondaryButton>
      <p className="mw-help">Review one tooltip. Images and recognized text stay in this browser. Review Changes compares against the current setup draft; Save equips saves applied changes.</p>
      <ScreenshotInput open={open} active={active} suspended={Boolean(summary)} onChange={inputChanged} />
      <fieldset disabled={busy} className="grid gap-3 min-w-0">
        <SecondaryButton disabled={!image} onClick={recognize}>{candidate ? 'Retry recognition' : 'Recognize screenshot'}</SecondaryButton>
        {candidate && <>
          {destinations.length > 1 && <SelectField label="Destination slot" value={matched?.slot ?? ''} disabled={Object.keys(patch).length > 0}
            onChange={event => {
              const slot = event.target.value
              if (!slot) return
              void run(async current => {
                const result = await owner().revalidate(candidate, { slot }, { reviewOptions: true })
                if (current()) { setSnapshots(owner().getOptions(result)); setCandidate(result); setPatch({}); setPartial(false) }
              })
            }}>
            <option value="">Choose ring or pendant position</option>
            {destinations.map(slot => <option key={slot} value={slot}>{slot}</option>)}
          </SelectField>}
          <SelectField label="Matched equipment (manual selection)" value={matched?.id ?? ''} onChange={event => changeIdentity(event.target.value)}>
            <option value="">Choose supported equipment</option>
            {choices.map(({ item: choice }) => <option key={choice.id} value={choice.id}>{choice.name}</option>)}
          </SelectField>
          {matched && <div className="flex items-center gap-3"><EquipmentIcon item={matched.item} /><strong>{matched.item.name}</strong><span>{matched.slot}</span></div>}
          <div aria-live="polite" className="grid gap-2">
            {Object.entries(candidate.fields).map(([key, field]) => <div key={key}>
              <strong>{names[key]}: {field.status}</strong>{field.reason && <span> — {field.reason.replaceAll('-', ' ')}</span>}
              {field.confidence !== null && field.confidence < 60 && <strong> · Uncertain reading; verify against the preview.</strong>}
              {field.confidence !== null && <span> · OCR indicator {Math.round(field.confidence)}/100 (not a correctness probability)</span>}
              {key !== 'equipment' && <label className="flex gap-2 items-center"><input type="checkbox" checked={selectedFields.includes(key)} onChange={event => setSelectedFields(previous => event.target.checked ? [...previous, key] : previous.filter(value => value !== key))} />Include {names[key]} if valid</label>}
              <details><summary>Recognized evidence</summary>{field.evidence.rows.map((row, index) => <p key={index}>{row.text}</p>)}</details>
              {field.details.lines?.filter(line => line.reason).map((line, index) => <p key={index} className="mw-help">{line.position ? `Line ${line.position}: ` : ''}{line.text} — {line.reason.replaceAll('-', ' ')}</p>)}
            </div>)}
          </div>
          <p className="mw-help">Missing, unsupported and invalid fields stay unchanged. Bonus Potential is never imported. {canPotential ? 'Potential row positions are preserved.' : 'Potential editing is unavailable without supported Legendary main-potential evidence.'}</p>
          {item && <EquipmentAnalysis key={matched.id} slot={matched.slot} item={item} offenseStat={CLASS_STATS[equipmentClass].offense}
            secondCopy reviewOptions={data} potentialReadOnly={!canPotential}
            onChange={changes => { setPatch(previous => ({ ...previous, ...changes })); setPartial(false) }} />}
          {incomplete && <label className="flex gap-2 items-center"><input type="checkbox" checked={partial} onChange={event => setPartial(event.target.checked)} />I explicitly accept only the valid flame lines; omitted lines will not be imported.</label>}
          <div className="mw-actions flex flex-wrap gap-2">
            <SecondaryButton onClick={() => void run(current => validate(current, false))}>Validate corrections</SecondaryButton>
            <PrimaryButton disabled={!matched || Object.keys(patch).length > 0 || (incomplete && selectedFields.includes('flames') && !partial)} onClick={() => void run(current => validate(current, true))}>Review Changes</PrimaryButton>
          </div>
        </>}
      </fieldset>
      {busy && <div role="status">{progress?.status ?? 'Validating equipment'}<progress aria-label="Recognition progress" max="1" value={progress?.progress ?? 0} /></div>}
      {error && <p role="alert" className="mw-field-error">{error}</p>}
      <SecondaryButton onClick={() => { stop(); onClose() }}>Cancel screenshot import</SecondaryButton>
    </ContentCard></div>
  </motion.section>
}
