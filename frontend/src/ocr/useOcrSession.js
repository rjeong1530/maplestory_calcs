import { useCallback, useEffect, useRef } from 'react'
import { createOcrSession } from './session.js'
import { bindOcrLifecycle } from './lifecycle.js'

// Future import UI must pass open AND route/tab active, plus its host element ref.
// Neither mounting nor StrictMode's effect replay initializes OCR.
export function useOcrSession({ open, active, hostRef }) {
  const owned = useRef(null)
  const close = useCallback(() => {
    owned.current?.dispose()
    owned.current = null
  }, [])
  useEffect(() => {
    if (!open || !active) close()
    return close
  }, [open, active, close])
  const recognize = useCallback((canvas, options) => {
    if (!open || !active) return Promise.reject(new DOMException('OCR import is closed.', 'AbortError'))
    if (owned.current?.session.closed) close()
    if (!owned.current) {
      const session = createOcrSession()
      owned.current = { session, dispose: bindOcrLifecycle(session, hostRef.current) }
    }
    return owned.current.session.recognize(canvas, options)
  }, [open, active, hostRef, close])
  return { recognize, cancel: close, close }
}
