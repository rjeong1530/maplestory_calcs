// Initial English anchors, not game-format guarantees. Refine with real fixtures.
export const DEFAULT_LAYOUT_CONFIG = {
  rowOverlap: 0.5,
  cellGapHeights: 2.5,
  minimumColumnRows: 2,
  minimumConfidence: 60,
  maxWords: 5000,
  maxTargetedPasses: 2,
  headers: [
    // Unsupported headings MUST precede the more general Potential heading.
    { kind: 'bonusPotential', supported: false, pattern: /^(?:bonus|additional) potential(?:\s*\([^)]*\))?$/i },
    { kind: 'bonusStats', supported: true, pattern: /^(?:expanded\s+)?bonus stats?(?:\s*[:-]\s*can['’]?t enhance)?\.?$/i },
    { kind: 'mainPotential', supported: true, pattern: /^(?:(?:main|rare|epic|unique|legendary)\s+)?potential(?:\s*(?:\((?:rare|epic|unique|legendary)\)|:\s*(?:rare|epic|unique|legendary|can['’]?t enhance)))?$/i },
    { kind: 'unsupported', supported: false, pattern: /^(?:exceptional|soul)\s*:/i },
    { kind: 'unsupported', supported: false, pattern: /^(?:can['’]?t equip duplicates|one-of-a-kind item|grants\b)/i },
    { kind: 'unsupported', supported: false, pattern: /\bequip duplicates\.?$/i },
    { kind: 'unsupported', supported: false, pattern: /^\(max \d+ time\(s\)\)?$/i },
    { kind: 'unsupported', supported: false, pattern: /^(?:set effects?|soul weapon|soul effects?|scroll enhancements?|spell trace)$/i },
  ],
  fields: {
    requiredJob: /^(?:req(?:uired)?\.?\s*(?:job|class)|job)\s*[:：]?\s*\S*/i,
    level: /^(?:req(?:uired)?\.?\s*(?:level|lev|lv)\.?|required level)\s*[:：]?\s*\d*/i,
    type: /^(?:equipment type|item type|weapon type|category|type)\s*[:：]/i,
    starForce: /^(?:star\s*force\b|(?:[★☆✦✧]\s*){2,}$)/i,
  },
  nonName: /^(?:\(?\s*(?:rare|epic|unique|legendary)(?:\s+item)?\s*\)?|untradable|trade disabled|equipped|locked|equipment|cannot be traded)$/i,
}

// Tooltip icons are often recognized as a single punctuation, digit or letter.
// Only strip one such token before an explicit heading, never arbitrary labels.
export const cleanTooltipHeading = text => normalizeLayoutText(text)
  .replace(/^[^\s]{1,2}\s+(?=(?:star\s*force|bonus stats|(?:bonus )?potential|exceptional|soul)\b)/i, '')
  .replace(/\s+[|[\]]$/, '').trim()

export function layoutConfig(overrides = {}) {
  const config = { ...DEFAULT_LAYOUT_CONFIG, ...overrides,
    fields: { ...DEFAULT_LAYOUT_CONFIG.fields, ...overrides.fields } }
  for (const key of ['rowOverlap', 'cellGapHeights', 'minimumColumnRows', 'minimumConfidence', 'maxWords', 'maxTargetedPasses']) {
    if (!Number.isFinite(config[key])) throw new TypeError(`Invalid layout configuration: ${key}.`)
  }
  if (config.rowOverlap <= 0 || config.rowOverlap > 1 || config.cellGapHeights <= 0
    || !Number.isInteger(config.minimumColumnRows) || config.minimumColumnRows < 1
    || config.minimumConfidence < 0 || config.minimumConfidence > 100
    || !Number.isInteger(config.maxWords) || config.maxWords < 1 || config.maxWords > 10000
    || !Number.isInteger(config.maxTargetedPasses) || config.maxTargetedPasses < 0 || config.maxTargetedPasses > 8) {
    throw new TypeError('Invalid layout limits.')
  }
  return config
}

export const normalizeLayoutText = text => text.normalize('NFKC').replace(/^[\s▶▼►▾]+|[\s:：]+$/g, '').replace(/\s+/g, ' ').trim()
export function matches(pattern, text) {
  // Clone so caller-supplied global/sticky regexes cannot retain state across runs.
  return new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, '')).test(text)
}
