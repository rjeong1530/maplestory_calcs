import { useEffect, useState } from 'react'
import { apiRequest } from '../api'
import useCalculationRequest from '../hooks/useCalculationRequest'
import StarForceStrategies from './StarForceStrategies'
import { SUCCESS_CHANCES } from '../data/successChances'
import { SegmentedControl, SelectField } from '../ui/controls'
import StarForceEstimateView from './StarForceEstimateView'
import './starforce-workshop.css'
import { defaultEnhancementModes } from '../data/starforce'

const initialForm = {
  destiny_transcendence: '',
  item_level: '200',
  start_star: '15',
  target_star: '22',
  replacement_cost_mesos: '0',
  shining_starforce_sunday: true,
  mvp_rank: 'none',
  superior_item: false,
  mode_by_star: undefined,
  safeguard_by_star: { 15: false, 16: false, 17: false },
}

export default function StarForceCalculator({ planner, view, setView }) {
  const [form, setForm] = useState(initialForm)
  const displayForm = { ...form, mode_by_star: defaultEnhancementModes(Number(form.destiny_transcendence), form.mode_by_star) }
  const { busy, error, result, retry, run, clear } = useCalculationRequest(JSON.stringify(form))
  const [costRows, setCostRows] = useState(null)
  const [costsBusy, setCostsBusy] = useState(true)
  const [costsError, setCostsError] = useState('')
  const [costRetry, setCostRetry] = useState(0)

  useEffect(() => {
    const level = Number(form.item_level)
    if (!Number.isInteger(level) || level <= 0 || level > 300) {
      return undefined
    }

    const controller = new AbortController()
    const query = new URLSearchParams({
      level: String(level),
      shining_starforce_sunday: String(form.shining_starforce_sunday),
      mvp_rank: form.mvp_rank,
      superior_item: String(form.superior_item),
    })
    // Wait for typing to settle instead of fetching a cost table per keystroke.
    const timer = setTimeout(() => {
      apiRequest(`/api/starforce-costs?${query}`, { signal: controller.signal })
        .then(data => { if (!controller.signal.aborted) setCostRows(data.costs_by_star) })
        .catch(requestError => {
          if (!controller.signal.aborted) {
            setCostRows(null)
            setCostsError(requestError.message)
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setCostsBusy(false)
        })
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [form.item_level, form.shining_starforce_sunday, form.mvp_rank, form.superior_item, costRetry])

  function update(event) {
    const { name, value, type, checked } = event.target
    setForm(current => ({ ...current, [name]: type === 'checkbox' ? checked : value,
      ...(name === 'destiny_transcendence' && value ? { item_level: '250', start_star: '22',
        target_star: value === '2' ? '25' : '22', replacement_cost_mesos: value === '2' ? '10000000000' : current.replacement_cost_mesos,
        superior_item: false } : {}) }))
    if (['item_level', 'shining_starforce_sunday', 'mvp_rank', 'superior_item'].includes(name)) {
      const level = Number(name === 'item_level' ? value : form.item_level)
      if (Number.isInteger(level) && level > 0 && level <= 300) {
        setCostsBusy(true)
        setCostsError('')
        setCostRetry(0)
      } else {
        setCostRows(null)
        setCostsBusy(false)
        setCostsError('Enter an equipment level from 1 to 300 to view tap costs.')
      }
    }
    clear()
  }

  function updateStarSetting(name, star, value) {
    setForm(current => ({
      ...current,
      [name]: { ...(name === 'mode_by_star' ? defaultEnhancementModes(Number(current.destiny_transcendence), current.mode_by_star) : current[name]), [star]: value },
    }))
    clear()
  }

  async function submit(event) {
    event.preventDefault()

    const payload = {
      percentiles: SUCCESS_CHANCES.map(chance => chance / 100),
      include_budget_distribution: true,
      item_level: Number(form.item_level),
      ...(form.destiny_transcendence ? { destiny_transcendence: Number(form.destiny_transcendence) } : {}),
      start_star: Number(form.start_star),
      target_star: Number(form.target_star),
      replacement_cost_mesos: Number(form.replacement_cost_mesos),
      shining_starforce_sunday: Boolean(form.shining_starforce_sunday),
      mvp_rank: form.mvp_rank,
      superior_item: form.superior_item,
      mode_by_star: Object.fromEntries(
        Object.entries(displayForm.mode_by_star).map(([star, mode]) => [star, Number(mode)]),
      ),
      safeguard_by_star: form.safeguard_by_star,
    }

    await run('/api/starforce-estimate', payload)
  }

  return (
    <div className="sf-workshop">
      <SelectField label="Equipment configuration" name="destiny_transcendence" value={form.destiny_transcendence} onChange={update}>
        <option value="">Custom equipment</option>
        <option value="1">Destiny weapon — first Transcendence (fixed 22)</option>
        <option value="2">Destiny weapon — second Transcendence (12–25)</option>
      </SelectField>
      {form.destiny_transcendence === '1' && <p className="mw-help">First Transcendence cannot be enhanced. Select second Transcendence after Liberation Part 2.</p>}
      <SegmentedControl className="starforce-view-switch mb-6" label="Star Force view" value={view} onChange={setView}
        options={[{ value: 'estimate', label: 'Custom estimate' }, { value: 'strategies', label: 'Compare strategies' }]} />
      <div hidden={view !== 'strategies'}><StarForceStrategies form={displayForm} onChange={update} planner={planner} /></div>
      <div hidden={view !== 'estimate'}>
        <StarForceEstimateView form={displayForm} update={update} updateStarSetting={updateStarSetting} submit={submit}
          busy={busy} error={error} retry={retry} result={result} costRows={costRows} costsBusy={costsBusy} costsError={costsError}
          retryCosts={() => { setCostsError(''); setCostsBusy(true); setCostRetry(value => value + 1) }} />
      </div>
    </div>
  )
}
