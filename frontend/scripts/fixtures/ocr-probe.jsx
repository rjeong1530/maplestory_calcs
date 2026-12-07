import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useOcrSession } from '../../src/ocr/useOcrSession.js'
import ScreenshotInput from '../../src/ocr/ScreenshotInput.jsx'

const NativeWorker = window.Worker
window.ocrCounts = { created: 0, terminated: 0 }
window.ocrEffectMounts = 0
window.Worker = class extends NativeWorker {
  constructor(...args) { super(...args); window.ocrCounts.created++ }
  terminate() { window.ocrCounts.terminated++; super.terminate() }
}
window.ocrViolations = []
document.addEventListener('securitypolicyviolation', event => window.ocrViolations.push(event.blockedURI))

export default function Probe() {
  const hostRef = useRef(null)
  const [open, setOpen] = useState(true)
  const [active, setActive] = useState(true)
  const ocr = useOcrSession({ open, active, hostRef })
  useEffect(() => { window.ocrEffectMounts++ }, [])
  useEffect(() => { window.ocrProbe = {
    ...ocr, setOpen, setActive,
    recognize: async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 720
      canvas.height = 110
      const context = canvas.getContext('2d')
      context.fillStyle = 'white'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.fillStyle = 'black'
      context.font = 'bold 42px Arial'
      context.fillText('MAPLE WORKSHOP 123', 20, 70)
      const progress = []
      try {
        const result = await ocr.recognize(canvas, { onProgress: value => progress.push(value), timeoutMs: 60_000 })
        return { ...result, progress }
      } finally { canvas.width = canvas.height = 0 }
    },
  }; return () => { delete window.ocrProbe } }, [ocr])
  return <div hidden={!active}><div ref={hostRef} hidden={!open}>OCR lifecycle fixture
    <ScreenshotInput open={open} active={active} onChange={value => { window.screenshotSelection = value }} />
  </div></div>
}
createRoot(document.getElementById('root')).render(<StrictMode><Probe /></StrictMode>)
