import { Tooltip } from '../ui/feedback'
import { SegmentedControl } from '../ui/controls'

export default function StarForceEnhancementSettings({
  modeByStar = {},
  safeguardByStar = {},
  onModeChange,
  onSafeguardChange,
  maximumStarForce = 22,
  disabled = false,
  className = '',
}) {
  const lastStar = Math.min(maximumStarForce, 22) - 1
  const stars = Array.from({ length: Math.max(0, lastStar - 14) }, (_, index) => index + 15)
  return <div className={`starforce-enhancement-settings ${className}`}>
    <div className="sf-mode-heading">
      <h3>Enhancement mode</h3>
      <span>Per-star settings <Tooltip content="Modes are the existing backend-defined enhancement policies for each star transition. Choose the policy you would use for that attempt."><span aria-label="Enhancement mode help" className="mw-muted">ⓘ</span></Tooltip></span>
    </div>
    <div className="starforce-mode-table">
      {stars.map(star => <div className="sf-mode-row" key={star}>
        <div className="sf-mode-label"><span>{star}★ → {star + 1}★</span>
          {star <= 17 ? <label className="sf-safeguard flex-row items-center gap-1.5 whitespace-nowrap text-[var(--text-secondary)] text-[11px] font-normal">
            <input className="m-0 h-[15px] w-[15px] shrink-0 p-0 accent-[var(--primary-hover)]" type="checkbox"
              aria-label={`Safeguard attempt from ${star} stars`} checked={safeguardByStar[star] === true}
              disabled={disabled} onChange={event => onSafeguardChange(star, event.target.checked)} />
            Safeguard <Tooltip content="Safeguard uses the existing protected-attempt rates for eligible 15★–17★ transitions and removes booms for that attempt."><span aria-label="Safeguard help" className="mw-muted">ⓘ</span></Tooltip>
          </label> : <span className="mw-muted">Safeguard N/A</span>}
        </div>
        <SegmentedControl label={`Enhancement mode from ${star} stars`} className="sf-mode-choices" disabled={disabled}
          value={String(modeByStar[star] ?? 1)}
          onChange={value => onModeChange(star, value)}
          options={(star <= 17 ? [1, 2, 3] : [1, 2, 3, 4]).map(mode => ({ value: String(mode), label: `Mode ${mode}` }))} />
      </div>)}
    </div>
    <p className="mw-help mt-4">Safeguarding applies only to selected 15★–17★ attempts. Boom recovery follows the star-specific rules.</p>
  </div>
}
