import { useCallback, useEffect, useRef, useState } from 'react'
import { apiRequest } from '../api'

// Results belong to the exact inputs that produced them, including while a
// hidden calculator is still mounted or an aborted fetch resolves late.
export default function useCalculationRequest(inputKey) {
  const [request, setRequest] = useState(null)
  const controllerRef = useRef(null)
  const activeRef = useRef(null)
  const sequenceRef = useRef(0)
  const lastRunRef = useRef(null)
  useEffect(() => () => {
    sequenceRef.current += 1
    controllerRef.current?.abort()
    controllerRef.current = null
    activeRef.current = null
  }, [inputKey])
  const current = request?.key === inputKey ? request : null

  const clear = useCallback(() => {
    sequenceRef.current += 1
    controllerRef.current?.abort()
    controllerRef.current = null
    activeRef.current = null
    setRequest(null)
  }, [])

  const run = useCallback(async (path, payload) => {
    const key = inputKey
    if (activeRef.current?.key === key && !activeRef.current.controller.signal.aborted) {
      return activeRef.current.promise
    }
    sequenceRef.current += 1
    const sequence = sequenceRef.current
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    lastRunRef.current = { path, payload, key }
    setRequest(previous => ({ key, busy: true, result: previous?.key === key ? previous.result : undefined }))
    const promise = apiRequest(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      }).then(result => {
        if (sequence === sequenceRef.current && !controller.signal.aborted) {
          setRequest({ key, result })
        }
        return result
      }).catch(error => {
        if (sequence === sequenceRef.current && !controller.signal.aborted) {
          setRequest({ key, error: error.message, errorKind: error.kind })
        }
        return null
      }).finally(() => {
        if (activeRef.current?.promise === promise) {
          activeRef.current = null
          if (controllerRef.current === controller) controllerRef.current = null
        }
      })
    activeRef.current = { key, controller, promise }
    return promise
  }, [inputKey])

  const retry = useCallback(() => {
    const lastRun = lastRunRef.current
    if (!lastRun || lastRun.key !== inputKey) return Promise.resolve(null)
    return run(lastRun.path, lastRun.payload)
  }, [inputKey, run])

  return {
    busy: Boolean(current?.busy),
    error: current?.error || '',
    errorKind: current?.errorKind || '',
    result: current?.result || null,
    run,
    retry,
    clear,
  }
}
