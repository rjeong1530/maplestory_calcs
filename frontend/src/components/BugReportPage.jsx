import { useRef, useState } from 'react'
import BugReportView from './BugReportView'
import './bug-workshop.css'
import { formatBugReport } from '../data/bugReport'
import { apiRequest } from '../api'

export default function BugReportPage() {
  const [fields, setFields] = useState({ area: 'Star Force', summary: '', steps: '', expected: '', actual: '', environment: '', contact: '' })
  const [report, setReport] = useState(null)
  const [copyStatus, setCopyStatus] = useState('')
  const [submission, setSubmission] = useState({})
  const [validationErrors, setValidationErrors] = useState({})
  const requestId = useRef(null)
  const sending = useRef(false)

  function change(event) {
    setFields(current => ({ ...current, [event.target.name]: event.target.value }))
    setValidationErrors(current => {
      if (!current[event.target.name]) return current
      const next = { ...current }
      delete next[event.target.name]
      return next
    })
    setReport(null)
    setCopyStatus('')
    setSubmission({})
    requestId.current = null
  }

  function invalid(event) {
    const messages = {
      summary: 'Enter a short title.',
      steps: 'Describe the steps needed to reproduce the issue.',
      expected: 'Describe what you expected to happen.',
      actual: 'Describe what happened instead.',
    }
    const name = event.target.name
    if (messages[name]) setValidationErrors(current => ({ ...current, [name]: messages[name] }))
  }

  function prepare(event) {
    event.preventDefault()
    const required = [
      ['summary', 'Enter a short title.'],
      ['steps', 'Describe the steps needed to reproduce the issue.'],
      ['expected', 'Describe what you expected to happen.'],
      ['actual', 'Describe what happened instead.'],
    ]
    const errors = Object.fromEntries(required
      .filter(([name]) => !fields[name].trim())
      .map(([name, message]) => [name, message]))
    if (fields.summary.length > 120) errors.summary = 'Use 120 characters or fewer.'
    for (const name of ['steps', 'expected', 'actual']) {
      if (fields[name].length > 2000) errors[name] = 'Use 2,000 characters or fewer.'
    }
    if (fields.environment.length > 200) errors.environment = 'Use 200 characters or fewer.'
    if (fields.contact.length > 200) errors.contact = 'Use 200 characters or fewer.'
    setValidationErrors(errors)
    if (Object.keys(errors).length) {
      document.getElementById(Object.keys(errors)[0])?.focus()
      return
    }
    setReport(formatBugReport(fields))
    setCopyStatus('')
    requestId.current ??= crypto.randomUUID()
  }

  async function submitReport() {
    if (sending.current || submission.saved) return
    sending.current = true
    setSubmission({ loading: true })
    try {
      const result = await apiRequest('/api/bug-reports', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...fields, request_id: requestId.current }),
      })
      setSubmission({ saved: result.report_id })
    } catch (error) {
      setSubmission({ error: error.message })
    } finally {
      sending.current = false
    }
  }

  async function copyReport() {
    try {
      await navigator.clipboard.writeText(report)
      setCopyStatus('Report copied.')
    } catch {
      setCopyStatus('Could not access the clipboard. Select and copy the report below, or download it.')
    }
  }

  function downloadReport() {
    const url = URL.createObjectURL(new Blob([report], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'maplestory-bug-report.txt'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <BugReportView {...{fields, report, copyStatus, submission, validationErrors, change, invalid, prepare, submitReport, copyReport, downloadReport}} />
}
