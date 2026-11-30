import { LoadingPlaceholder } from '../ui/loading'
import { useEffect, useRef, useState } from 'react'
import { apiRequest } from '../api'
import CalculatorForm from './CalculatorForm'
import Results from './Results'
import './potential-workshop.css'
import { ContentCard } from '../ui/layout'
import { SecondaryButton } from '../ui/controls'

export default function PotentialCalculator() {
  const [options, setOptions] = useState(null)
  const [optionsError, setOptionsError] = useState('')
  const [optionsRetry, setOptionsRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const activeRef = useRef(null)
  const sequenceRef = useRef(0)
  const lastPayloadRef = useRef(null)
  useEffect(() => () => {
    sequenceRef.current += 1
    activeRef.current?.controller.abort()
    activeRef.current = null
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    apiRequest('/api/options', { signal: controller.signal })
      .then(setOptions)
      .catch(error => {
        if (!controller.signal.aborted) setOptionsError(error.message)
      })
    return () => controller.abort()
  }, [optionsRetry])

  async function calculate({ cube_sale, ...payload }) {
    const requestKey = JSON.stringify({ ...payload, cube_sale })
    if (activeRef.current?.key === requestKey && !activeRef.current.controller.signal.aborted) {
      return activeRef.current.promise
    }
    sequenceRef.current += 1
    const sequence = sequenceRef.current
    activeRef.current?.controller.abort()
    const controller = new AbortController()
    activeRef.current = { key: requestKey, controller }
    lastPayloadRef.current = { ...payload, cube_sale }
    setBusy(true)
    setError('')
    const promise = apiRequest('/api/probability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      }).then(calculated => {
        if (sequence === sequenceRef.current && !controller.signal.aborted) {
          setResult({ ...calculated, cube_type: payload.cube_type, cube_sale })
        }
        return calculated
      }).catch(error => {
        if (sequence === sequenceRef.current && !controller.signal.aborted) setError(error.message)
        return null
      }).finally(() => {
        if (sequence === sequenceRef.current && !controller.signal.aborted) setBusy(false)
        if (activeRef.current?.promise === promise) activeRef.current = null
      })
    activeRef.current.promise = promise
    return promise
  }

  function retry() {
    return lastPayloadRef.current ? calculate(lastPayloadRef.current) : Promise.resolve(null)
  }

  return (
    <>
      {optionsError ? (
        <ContentCard role="alert">
          <p className="potential-error">{optionsError}</p>
          <SecondaryButton onClick={() => {
            setOptionsError('')
            setOptionsRetry(value => value + 1)
          }}>
            Retry connection
          </SecondaryButton>
        </ContentCard>
      ) : !options ? (
        <LoadingPlaceholder label={<>Loading calculator options…</>} />
      ) : (
        <>
          <div className="potential-calculator">
            <CalculatorForm
              options={options}
              busy={busy}
              onCalculate={calculate}
              onChange={() => { setResult(null); setError('') }}
              results={<Results result={result} busy={busy} error={error} onRetry={retry} />}
            />
          </div>
          <footer>
            Independent-roll estimates. Meso budgets use your cost per cube; tier-ups and keep/replace decisions are not included.
          </footer>
        </>
      )}
    </>
  )
}
