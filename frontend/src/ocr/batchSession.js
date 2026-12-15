import { createOcrSession } from './session.js'
import { createRecognitionPipeline } from './recognitionPipeline.js'
import { createRecognitionOptions } from './recognitionOptions.js'
import { createScreenshotSession } from './screenshotSession.js'
import { inspectScreenshot, MAX_SCREENSHOT_BYTES } from './screenshot.js'
import { tooltipPreprocessing } from './preprocess.js'
import { importEquipment } from '../data/equipmentSave.js'
import { enhancementSupport } from '../data/enhancementSupport.js'
import { editorCorrections, mergeRecognitionDrafts } from './importDraft.js'
import { createImportReview, importReviewEntry } from './importChanges.js'

export const BATCH_LIMITS = Object.freeze({ files: 24, bytes: 48 * 1024 * 1024, reviewBytes: 16 * 1024 * 1024 })
const abort = () => new DOMException('Batch operation cancelled.', 'AbortError')
const fields = ['starForce', 'flames', 'potential']
const hashFile = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('')

export function batchRequirements(candidate, selectedFields, equipment, partialFlames = false) {
  const match = candidate?.fields.equipment.value
  if (!match) return { unresolved: true, replacement: false, incomplete: true }
  const supported = enhancementSupport(match.item, match.slot)
  return { unresolved: false, replacement: Boolean(equipment[match.slot] && equipment[match.slot].id !== match.id),
    incomplete: fields.some(key => supported[key] && (!selectedFields.includes(key) || candidate.fields[key].status !== 'accepted')),
    partialFlames: candidate.fields.flames.status === 'partial' && selectedFields.includes('flames') && partialFlames }
}

// Queue owns files/results; one shared worker and one decoded source at a time.
export function createBatchSession({ equipmentClass, onChange = () => {}, createOcr = createOcrSession,
  createSource = createScreenshotSession, createPipeline = createRecognitionPipeline, request,
  inspect = inspectScreenshot, hash = hashFile, limits = BATCH_LIMITS } = {}) {
  const rows = new Map(), options = createRecognitionOptions(request)
  // Progress changes frequently; review evidence changes only after validation.
  // Cache detached, recursively frozen presentation copies, never private records.
  const presentations = new WeakMap()
  const replacementApprovals = new WeakMap()
  function immutableCopy(value) {
    if (!value) return value
    if (!presentations.has(value)) {
      const freeze = object => {
        if (object && typeof object === 'object' && !Object.isFrozen(object)) {
          for (const child of Object.values(object)) freeze(child)
          Object.freeze(object)
        }
        return object
      }
      presentations.set(value, freeze(structuredClone(value)))
    }
    return presentations.get(value)
  }
  let ocr = null, preview = null, previewCanvas = null, active = null, busy = false, closed = false, epoch = 0, sequence = 0
  function emit() { if (!closed) onChange() }
  function check(token) { if (closed || token !== epoch) throw abort() }
  function entry(id) { const row = rows.get(id); if (!row) throw new Error('Screenshot was removed.'); return row }
  function releasePreview() {
    preview?.close(); preview = null
    if (previewCanvas) previewCanvas.width = previewCanvas.height = 0
    previewCanvas = null
  }
  function dispose(row) { row.pipeline?.close(); row.source?.close(); row.pipeline = row.source = row.candidate = row.snapshots = null; row.reviewBytes = 0 }
  function capture(row, candidate) {
    const snapshots = row.pipeline.getOptions(candidate)
    // UTF-16 serialized evidence budget includes a multiplier for private layout
    // records. Limits complement the engine's bounded words/passes, not heap telemetry.
    const bytes = 4 * JSON.stringify(candidate).length + 2 * JSON.stringify(snapshots).length
    if (bytes + [...rows.values()].filter(other => other !== row).reduce((n, other) => n + other.reviewBytes, 0) > limits.reviewBytes) {
      dispose(row)
      row.status = 'error'; row.confirmed = false
      row.error = 'Batch review memory limit reached. Remove items or use a smaller batch.'
      throw new Error('Batch review memory limit reached. Remove items or use a smaller batch.')
    }
    row.candidate = candidate; row.snapshots = snapshots; row.reviewBytes = bytes
    row.slot = candidate.fields.equipment.value?.slot ?? row.slot
    row.status = candidate.fields.equipment.value ? 'review' : candidate.status === 'rejected' ? 'rejected' : 'needs-destination'
    row.confirmed = false
    if (candidate.fields.flames.reason === 'enhancement-not-applicable') row.needsPartial = row.partialFlames = false
    else row.needsPartial ||= candidate.fields.flames.status === 'partial'
    emit()
  }
  async function exclusive(work) {
    if (closed) throw abort()
    if (busy) throw new Error('Wait for the current batch operation or cancel it first.')
    busy = true; const token = epoch; emit()
    try { return await work(token) }
    finally { busy = false; active = null; emit() }
  }
  async function recognizeRow(row, token) {
    dispose(row); row.confirmed = false; row.error = ''; row.status = 'recognizing'; row.progress = null
    row.replace = row.incomplete = row.partialFlames = row.needsPartial = false
    active = row; row.source = createSource(); emit()
    try {
      const dimensions = await row.source.load(row.file); check(token)
      ocr ??= createOcr()
      // Each pipeline owns its evidence and abort signals; queue owns the worker.
      const bridge = { recognize: (...args) => ocr.recognize(...args), cancel() {}, close() {} }
      row.pipeline = createPipeline({ createOcr: () => bridge, sharedOptions: options, request })
      const candidate = await row.pipeline.recognize({ source: row.source, equipmentClass, slot: row.slot }, {
        preprocessing: tooltipPreprocessing(dimensions.width, dimensions.height), reviewOptions: true,
        onProgress: progress => { if (!closed && token === epoch) { row.progress = progress; emit() } },
      })
      check(token); capture(row, candidate)
    } catch (error) {
      dispose(row)
      if (!closed && rows.has(row.id)) { row.status = error.name === 'AbortError' ? 'cancelled' : 'error'; row.error = error.name === 'AbortError' ? '' : error.message }
      if (error.name === 'AbortError') throw error
    } finally {
      if (row.source && !row.source.closed) row.source.releaseImage()
      active = null; emit()
    }
  }
  async function validateRow(row, edits, token) {
    if (!row.candidate) throw new Error('Recognize the screenshot first.')
    active = row
    const candidate = await row.pipeline.revalidate(row.candidate, edits, { reviewOptions: true, seeds: row.snapshots })
    check(token); capture(row, candidate); active = null
    return candidate
  }
  function requireConsent(row, profile, deferReplacement = false) {
    const needs = batchRequirements(row.candidate, row.fields, profile.equipment, row.partialFlames)
    if (needs.unresolved) throw new Error(`${row.name}: choose supported equipment and an explicit destination.`)
    if (!deferReplacement && needs.replacement && !row.replace) throw new Error(`${row.name}: explicitly confirm equipment replacement.`)
    if ((needs.incomplete || row.needsPartial) && !row.incomplete) throw new Error(`${row.name}: explicitly confirm incomplete enhancement import.`)
    return needs
  }
  async function acceptedRows(ids, profileText, token, { summary = false, removeConflicts = false, deferReplacement = false } = {}) {
    const profile = importEquipment(profileText)
    if (profile.equipmentClass !== equipmentClass) throw new Error('Equipment class changed; reopen screenshot import.')
    if (!ids.length || new Set(ids).size !== ids.length) throw new Error('Choose distinct screenshots to confirm.')
    const selected = ids.map(entry)
    for (const row of selected) requireConsent(row, profile, deferReplacement)
    // Duplicate destinations and overall/bottom conflicts are rejected atomically.
    if (!summary) mergeRecognitionDrafts(profileText, selected.map(row => ({ equipment: row.candidate.fields.equipment.value, updates: {} })), { removeConflicts })
    const accepted = []
    for (const row of selected) {
      // Cached option validation can otherwise chain every row through microtasks
      // without giving input/cancellation or painting a turn on the main thread.
      await new Promise(resolve => setTimeout(resolve, 0))
      check(token)
      active = row
      const value = await row.pipeline.accept(row.candidate, { fields: row.fields, acceptPartialFlames: row.partialFlames, seeds: row.snapshots })
      check(token); capture(row, value.candidate); requireConsent(row, profile, deferReplacement)
      if (!Object.keys(value.updates).length) throw new Error(`${row.name}: no supported enhancements selected.`)
      accepted.push(value)
    }
    return { selected, accepted, text: summary ? null : mergeRecognitionDrafts(profileText, accepted, { removeConflicts }) }
  }
  const queue = {
    get busy() { return busy },
    get closed() { return closed },
    snapshot({ immutable = false } = {}) {
      return [...rows.values()].map(({ file: _file, source: _source, pipeline: _pipeline, candidate, snapshots, ...row }) => ({
        ...structuredClone(row), candidate: immutable ? immutableCopy(candidate) : structuredClone(candidate),
        snapshots: immutable ? immutableCopy(snapshots) : structuredClone(snapshots),
      }))
    },
    async add(files) {
      return exclusive(async token => {
        const inputs = Array.from(files)
        if (inputs.length + rows.size > limits.files) throw new Error(`Choose at most ${limits.files} screenshots per batch.`)
        const total = [...rows.values()].reduce((n, row) => n + row.file.size, 0) + inputs.reduce((n, file) => n + file.size, 0)
        if (total > limits.bytes) throw new Error('Batch files must total at most 48 MiB.')
        const pending = [], hashes = new Set([...rows.values()].map(row => row.hash)), duplicates = []
        for (const file of inputs) {
          if (!(file instanceof Blob) || !file.size || file.size > MAX_SCREENSHOT_BYTES) throw new Error('Each screenshot must be a PNG/JPEG up to 12 MiB.')
          const bytes = new Uint8Array(await file.arrayBuffer()); check(token)
          inspect(bytes, file.type) // Header validation, no image decoding during admission.
          const digest = await hash(bytes); check(token)
          if (hashes.has(digest)) { duplicates.push(file.name); continue }
          hashes.add(digest)
          pending.push({ id: String(++sequence), name: file.name, file, hash: digest, status: 'queued', slot: undefined,
            candidate: null, snapshots: null, reviewBytes: 0, fields: [...fields], partialFlames: false,
            needsPartial: false, incomplete: false, replace: false, confirmed: false, error: '', progress: null })
        }
        for (const row of pending) rows.set(row.id, row)
        emit(); return { added: pending.length, duplicates }
      })
    },
    process(ids) { return exclusive(async token => {
      releasePreview()
      const selected = ids ? ids.map(entry) : [...rows.values()].filter(row => ['queued', 'cancelled'].includes(row.status))
      for (const row of selected) { check(token); await recognizeRow(row, token) }
    }) },
    edit(id, patch) {
      return exclusive(async token => {
        const row = entry(id)
        row.incomplete = row.partialFlames = false; row.confirmed = false
        return validateRow(row, editorCorrections(patch, row.snapshots), token)
      })
    },
    destination(id, slot, selection) {
      return exclusive(async token => {
        const edits = { slot }
        if (selection) Object.assign(edits, { selectionId: selection.id, identity: { name: selection.name, level: null, type: null, requiredJob: null } })
        const row = entry(id); row.slot = slot; row.replace = row.incomplete = false
        await validateRow(row, edits, token)
      })
    },
    consent(id, changes) {
      if (busy || closed) throw new Error('Wait for the current batch operation.')
      if (Object.keys(changes).some(key => !['fields', 'partialFlames', 'incomplete', 'replace'].includes(key))) throw new Error('Unsupported review setting.')
      if (changes.fields && (!Array.isArray(changes.fields) || changes.fields.some(key => !fields.includes(key)))) throw new Error('Unsupported enhancement field.')
      for (const key of ['partialFlames', 'incomplete', 'replace']) if (key in changes && typeof changes[key] !== 'boolean') throw new Error('Confirmation must be explicit.')
      const row = entry(id); Object.assign(row, changes, { confirmed: false }); emit()
    },
    confirm(ids, profile) { return exclusive(async token => {
      const { selected } = await acceptedRows(ids, profile, token, { removeConflicts: true })
      check(token); for (const row of selected) { row.confirmed = true; replacementApprovals.set(row, profile) }
      emit()
    }) },
    apply(profile) { return exclusive(async token => {
      const ids = [...rows.values()].filter(row => row.confirmed).map(row => row.id)
      const result = await acceptedRows(ids, profile, token)
      check(token); return result.text // Caller performs exactly one imported-draft update.
    }) },
    prepareSummary(profile, { all = false } = {}) { return exclusive(async token => {
      const ids = [...rows.values()].filter(row => all || row.confirmed).map(row => row.id)
      if (all && [...rows.values()].some(row => ['queued', 'recognizing', 'cancelled'].includes(row.status))) throw new Error('Finish processing every screenshot before reviewing changes.')
      const result = await acceptedRows(ids, profile, token, { summary: true, deferReplacement: all })
      check(token)
      const accepted = new Map(result.selected.map((row, index) => [row.id, result.accepted[index]]))
      for (const row of result.selected) row.confirmed = true
      const review = createImportReview(profile, [...rows.values()].map(row => importReviewEntry(row.id, accepted.get(row.id), row.candidate,
        { label: row.name, selectedFields: row.fields, flameOptions: row.snapshots?.flame?.data, replacementConfirmed: row.replace && replacementApprovals.get(row) === profile })))
      releasePreview(); ocr?.cancel()
      return review
    }) },
    preview(id, canvas) { return exclusive(async token => {
      releasePreview(); const row = entry(id)
      preview = createSource(); previewCanvas = canvas
      try { await preview.load(row.file); check(token); preview.drawPreview(canvas) }
      finally { preview?.close(); preview = null }
    }) },
    remove(id) {
      if (busy && active?.id !== id) throw new Error('Wait or cancel processing before removing a pending screenshot.')
      if (active?.id === id) queue.cancel()
      const row = entry(id); dispose(row); rows.delete(id); releasePreview(); emit()
    },
    cancel() {
      epoch++; active?.pipeline?.cancel(); active?.source?.close(); ocr?.cancel(); releasePreview()
      if (active) { active.confirmed = false; active.status = 'cancelled' }
      emit()
    },
    close() {
      if (closed) return
      queue.cancel(); closed = true
      for (const row of rows.values()) dispose(row)
      rows.clear(); options.clear(); ocr?.close(); ocr = null
    },
  }
  return queue
}
