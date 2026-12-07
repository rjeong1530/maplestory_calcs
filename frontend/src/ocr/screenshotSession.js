import { decodeScreenshot } from './screenshot.js'
import { drawProcessed, preprocessingPlan } from './preprocess.js'

const abortError = () => new DOMException('Screenshot session closed.', 'AbortError')

// Owns one immutable original bitmap and at most one temporary processing canvas.
export function createScreenshotSession({ decode = decodeScreenshot, makeCanvas = () => document.createElement('canvas') } = {}) {
  let original = null
  let working = null
  let busy = false
  let closed = false
  let controller = new AbortController()
  let revision = 0
  const check = () => { if (closed) throw abortError() }
  function enter() { check(); if (busy) throw new Error('Screenshot processing is already running.'); busy = true }
  return {
    get closed() { return closed },
    get revision() { return revision },
    get signal() { return controller.signal },
    get dimensions() { return original ? { width: original.width, height: original.height } : null },
    async load(file) {
      enter()
      controller.abort()
      controller = new AbortController()
      revision++
      // Release the previous full-resolution original before decoding a replacement.
      original?.close(); original = null
      try {
        const decoded = await decode(file, { signal: controller.signal })
        if (closed) { decoded.close(); throw abortError() }
        original = decoded
        return this.dimensions
      } finally { busy = false }
    },
    drawPreview(canvas) {
      check()
      if (!original) throw new Error('Choose a screenshot first.')
      const scale = Math.min(1, 1000 / Math.max(original.width, original.height))
      canvas.width = Math.max(1, Math.round(original.width * scale))
      canvas.height = Math.max(1, Math.round(original.height * scale))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Canvas preview is unavailable.')
      context.drawImage(original, 0, 0, canvas.width, canvas.height)
    },
    async process(settings, consume) {
      enter()
      try {
        if (!original) throw new Error('Choose a screenshot first.')
        if (typeof consume !== 'function') throw new TypeError('Provide a sequential canvas consumer.')
        const plans = preprocessingPlan(original.width, original.height, settings)
        working = makeCanvas()
        for (let index = 0; index < plans.length; index++) {
          check()
          drawProcessed(working, original, plans[index])
          // Consumer must finish using the canvas before resolving; no image/result queue.
          await consume(working, { ...plans[index], index, signal: controller.signal })
          check()
        }
      } finally {
        if (working) working.width = working.height = 0
        working = null
        busy = false
      }
    },
    // Retain the revision/signal used by validation, but no decoded pixels.
    // Loading another file still invalidates every prior candidate as before.
    releaseImage() {
      check()
      if (busy) throw new Error('Finish image processing before releasing pixels.')
      original?.close(); original = null
    },
    close() {
      if (closed) return
      closed = true
      revision++
      controller.abort()
      original?.close(); original = null
      if (working) working.width = working.height = 0
      working = null
    },
  }
}
