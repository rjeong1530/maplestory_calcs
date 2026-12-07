import { useEffect, useRef, useState } from 'react'
import { InputField, SecondaryButton } from '../ui/controls'
import { SCREENSHOT_ACCEPT, screenshotFromTransfer } from './screenshot.js'
import { cropRegion } from './preprocess.js'
import { createScreenshotSession } from './screenshotSession.js'
import { bindOcrLifecycle } from './lifecycle.js'

// Mount inside the future lazy import UI. onChange receives {source, region} or
// null; source remains owned by this component and expires on replacement/close.
export default function ScreenshotInput({ open = true, active = true, onChange }) {
  return open && active ? <Input onChange={onChange} /> : null
}

function Input({ onChange }) {
  const host = useRef(null)
  const preview = useRef(null)
  const owner = useRef(null)
  const dispose = useRef(null)
  const loading = useRef(false)
  const notify = useRef(onChange)
  const [dimensions, setDimensions] = useState(null)
  const [region, setRegion] = useState(null)
  const [fields, setFields] = useState({ x: '0', y: '0', width: '', height: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { notify.current = onChange }, [onChange])
  useEffect(() => () => { dispose.current?.(); dispose.current = null }, [])

  async function load(file) {
    if (loading.current) return
    loading.current = true
    setBusy(true)
    setError('')
    dispose.current?.()
    const source = createScreenshotSession()
    owner.current = source
    dispose.current = bindOcrLifecycle({ close() {
      source.close()
      if (owner.current !== source) return
      owner.current = null
      if (preview.current) preview.current.width = preview.current.height = 0
      notify.current?.(null)
      setDimensions(null)
      setRegion(null)
    } }, host.current)
    setDimensions(null)
    setRegion(null)
    if (preview.current) preview.current.width = preview.current.height = 0
    notify.current?.(null)
    try {
      const size = await source.load(file)
      if (source.closed || owner.current !== source) return
      setDimensions(size)
      const next = cropRegion(size.width, size.height)
      setRegion(next)
      setFields(Object.fromEntries(Object.entries(next).map(([key, value]) => [key, String(value)])))
      source.drawPreview(preview.current)
      notify.current?.({ source, region: next })
    } catch (failure) {
      source.close()
      if (owner.current === source && failure.name !== 'AbortError') setError(failure.message)
    } finally { loading.current = false; setBusy(false) }
  }
  function receive(transfer) {
    try { void load(screenshotFromTransfer(transfer)) }
    catch (failure) { setError(failure.message) }
  }
  function applyCrop(reset = false) {
    try {
      const next = cropRegion(dimensions.width, dimensions.height, reset ? undefined
        : Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value.trim() ? Number(value) : NaN])))
      setRegion(next)
      setFields(Object.fromEntries(Object.entries(next).map(([key, value]) => [key, String(value)])))
      setError('')
      notify.current?.({ source: owner.current, region: next })
    } catch (failure) { setError(failure.message) }
  }
  return <section ref={host} aria-label="Screenshot input" tabIndex={0} className="grid gap-3"
    onPaste={event => {
      if (!event.clipboardData.files.length) return
      event.preventDefault()
      receive(event.clipboardData)
    }}
    onDragOver={event => {
      if (Array.from(event.dataTransfer.types).includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy' }
    }}
    onDrop={event => { event.preventDefault(); receive(event.dataTransfer) }}>
    <InputField label="Screenshot" type="file" accept={SCREENSHOT_ACCEPT} disabled={busy}
      hint="Choose, drop, or paste one PNG or JPEG here. Maximum 12 MiB and 16 megapixels. Images stay in this browser."
      onChange={event => {
        const files = Array.from(event.target.files ?? [])
        event.target.value = ''
        if (files.length) receive({ files })
      }} />
    {busy && <p role="status">Reading screenshot…</p>}
    {error && <p role="alert" className="mw-field-error">{error}</p>}
    <div hidden={!dimensions} className="relative w-fit max-w-full">
      <canvas ref={preview} width={0} height={0} role="img" aria-label="Original screenshot preview"
        className="block max-w-full h-auto" />
      {dimensions && region && <div aria-hidden="true" className="absolute border-2 border-solid border-accent pointer-events-none"
        style={{ left: `${region.x / dimensions.width * 100}%`, top: `${region.y / dimensions.height * 100}%`,
          width: `${region.width / dimensions.width * 100}%`, height: `${region.height / dimensions.height * 100}%` }} />}
    </div>
    {dimensions && <fieldset className="grid gap-3" disabled={busy}>
      <legend>Optional crop (original image pixels)</legend>
      <div className="grid grid-cols-2 gap-3">
        {['x', 'y', 'width', 'height'].map(key => <InputField key={key} label={`Crop ${key}`} type="number" step="1"
          min={key === 'x' || key === 'y' ? 0 : 1} max={key === 'x' || key === 'width' ? dimensions.width : dimensions.height}
          value={fields[key]} onChange={event => setFields(current => ({ ...current, [key]: event.target.value }))} />)}
      </div>
      <div className="mw-actions"><SecondaryButton onClick={() => applyCrop()}>Apply crop</SecondaryButton>
        <SecondaryButton onClick={() => applyCrop(true)}>Use full image</SecondaryButton></div>
    </fieldset>}
  </section>
}
