import { memo, useId, useMemo, useState } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { count } from '../data/numberFormat'
import './probability-chart.css'

// Plot the backend's sampled CDF as steps. No interpolation, fitted curve,
// independent-roll formula, or new probability computation is introduced.
export default memo(function StarForceProbabilityChart({ distribution,
  footnote = 'Sampled estimates, including boom recovery. Use the budget controls below for exact grid lookups.' }) {
  const id = useId()
  const reduced = useReducedMotion()
  const [activeIndex, setActiveIndex] = useState(null)
  const values = distribution?.probabilities
  const last = values?.length ? values.length - 1 : 0
  const width = 320
  const height = 160
  const path = useMemo(() => !values?.length ? '' : values.map((value, i) => i === 0
    ? `M0,${height * (1 - value)}`
    : `H${last ? i / last * width : 0}V${height * (1 - value)}`).join(' '), [values, last])
  if (!values?.length || !(distribution.step_mesos > 0)) return null
  const sampledMax = last * distribution.step_mesos
  const budgetLabel = value => value >= 1e9 ? `${(value / 1e9).toLocaleString('en-US', { maximumFractionDigits: 1 })}B`
    : value >= 1e6 ? `${(value / 1e6).toLocaleString('en-US', { maximumFractionDigits: 1 })}M` : count(value)
  const selectedIndex = activeIndex == null ? null : Math.max(0, Math.min(last, activeIndex))
  const sampleBudget = selectedIndex == null ? null : selectedIndex * distribution.step_mesos
  const sampleProbability = selectedIndex == null ? null : values[selectedIndex]
  const accessibleIndex = selectedIndex ?? Math.round(last / 2)

  function setIndexFromPointer(event) {
    const svg = event.currentTarget.ownerSVGElement
    const transform = event.currentTarget.getScreenCTM()
    if (!svg || !transform) return
    const point = svg.createSVGPoint()
    point.x = event.clientX
    point.y = event.clientY
    const x = point.matrixTransform(transform.inverse()).x
    setActiveIndex(last ? Math.round(Math.max(0, Math.min(width, x)) / width * last) : 0)
  }

  function moveIndex(event) {
    const currentIndex = selectedIndex ?? accessibleIndex
    let nextIndex
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') nextIndex = currentIndex + 1
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') nextIndex = currentIndex - 1
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = last
    else return
    event.preventDefault()
    setActiveIndex(Math.max(0, Math.min(last, nextIndex)))
  }

  const activeX = selectedIndex == null ? null : last ? selectedIndex / last * width : 0
  const activeY = selectedIndex == null ? null : height * (1 - sampleProbability)
  return <motion.figure className="sf-chart" initial={reduced ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: reduced ? 0 : .25 }}>
    <figcaption id={`${id}-title`}>Cumulative success probability</figcaption>
    <svg viewBox="0 0 380 215" role="group" aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`}>
      <desc id={`${id}-description`}>Chance of reaching the target within a meso budget, using the returned probability samples. Sampled budgets range from 0 to {count(sampledMax)} mesos. Final sampled chance: {(values.at(-1) * 100).toFixed(3)} percent.</desc>
      <g transform="translate(42 12)">
        {[0, .25, .5, .75, 1].map(value => <g key={value}>
          <line x1="0" x2={width} y1={height * (1 - value)} y2={height * (1 - value)} stroke="var(--border)" strokeDasharray="3 3" />
          <text x="-7" y={height * (1 - value) + 3} textAnchor="end">{value * 100}%</text>
        </g>)}
        <path d={path} fill="none" stroke="var(--purple)" strokeWidth="2" />
        {[0, .5, 1].map(fraction => <text key={fraction} x={fraction * width} y={height + 18} textAnchor={fraction === 0 ? 'start' : fraction === 1 ? 'end' : 'middle'}>{budgetLabel(sampledMax * fraction)}</text>)}
        <text x={width / 2} y={height + 37} textAnchor="middle">Meso budget</text>
        <rect x="0" y="0" width={width} height={height} fill="transparent" pointerEvents="all"
          className="sf-chart-hit-area" role="slider" tabIndex="0" aria-label="Inspect sampled meso budget and success probability"
          aria-orientation="horizontal" aria-valuemin="0" aria-valuemax={last} aria-valuenow={accessibleIndex}
          aria-valuetext={`${count(accessibleIndex * distribution.step_mesos)} mesos, ${(values[accessibleIndex] * 100).toFixed(3)}% success probability. Use arrow keys to inspect samples.`}
          onPointerMove={setIndexFromPointer}
          onPointerLeave={event => {
            if (event.currentTarget.ownerDocument.activeElement !== event.currentTarget) setActiveIndex(null)
          }}
          onFocus={() => setActiveIndex(current => current == null ? Math.round(last / 2) : Math.min(last, current))}
          onBlur={() => setActiveIndex(null)}
          onKeyDown={moveIndex} />
        {selectedIndex != null && <g className="sf-chart-active-point" pointerEvents="none" aria-hidden="true">
          <line x1={activeX} x2={activeX} y1="0" y2={height} />
          <circle cx={activeX} cy={activeY} r="4" />
        </g>}
      </g>
    </svg>
    <p className="sf-chart-readout" aria-live="polite">
      {sampleBudget == null
        ? 'Hover a point, or focus the graph and use arrow keys to inspect samples.'
        : <>Budget: <strong>{count(sampleBudget)} mesos</strong> · Success probability: <strong>{(sampleProbability * 100).toFixed(3)}%</strong></>}
    </p>
    <p className="mw-help">{footnote}</p>
  </motion.figure>
})
