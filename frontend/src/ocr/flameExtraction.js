import { FLAME_LABELS, LINE_FIELDS, validEquipmentLine, restoreEquipmentLines } from '../data/equipmentLines.js'
import { flameOptionsContext } from './flameOptions.js'

const normalize = text => text.normalize('NFKC').replace(/[−–—]/g, '-').replace(/\s+/g, ' ').trim()
const aliases = Object.entries(FLAME_LABELS).flatMap(([option, label]) => {
  const names = [label, label.replace(/\s*%$/, ''), option.replace(/_/g, ' ')]
  if (option.includes('+')) names.push(option.split('+').reverse().join(' + '))
  const extras = { ATT: ['ATT', 'Attack Power'], MATT: ['MATT', 'Magic ATT', 'Magic Attack Power'],
    MAX_HP: ['HP'], MAX_MP: ['MP'], DEF: ['DEF'], MOVE_SPEED: ['Speed'],
    ALL_STAT_PCT: ['All Stat', 'All Stat %'], BOSS_DAMAGE_PCT: ['Boss Damage'], LEVEL_REDUCTION: ['Required Level Reduction'] }
  return [...new Set([...names, ...(extras[option] ?? [])])].map(name => ({ option, name,
    pattern: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s*')}(?=\\s|[:：+%\\-\\d]|$)`, 'i') }))
}).sort((a, b) => b.name.length - a.name.length)

// Only explicit tier markers are read. Bare numbers are always displayed values.
export function parseFlameLine(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 300) return { status: 'manual-review', reason: 'invalid-line' }
  let body = normalize(text)
  // Numbered square tier icons, scoped to the expanded Bonus Stats section.
  body = body.replace(/^([1-7])\s+(?=[A-Za-z])/, '(Tier $1) ')
    .replace(/^(?:[©®○●£&[]|[OBCEGIl£158[\]()]{1,2})\s*(?=(?:STR|DEX|INT|LUK|All Stats|Attack Power|Boss Damage)\b)/, '')
    .replace(/\b(STR|DEX|INT|LUK)\s*,\s*(STR|DEX|INT|LUK)\b/gi, '$1 + $2')
  const tiers = []
  body = body.replace(/[[(]?\s*\b(?:tier|stage|t)\s*[:=]?\s*([^\s()[\]]+)\s*[\])]?/gi, (_, token) => {
    const numeric = token.replace(/[oO]/g, '0').replace(/[Il|]/g, '1')
    tiers.push(/^[+-]?\d+(?:\.\d+)?$/.test(numeric) ? Number(numeric) : null)
    return ' '
  }).trim()
  if (tiers.some(tier => tier !== null && (!Number.isInteger(tier) || tier < 1 || tier > 7))) {
    return { status: 'rejected', reason: 'invalid-tier' }
  }
  if (tiers.length > 1) return { status: 'manual-review', reason: 'multiple-tier-indicators' }
  const alias = aliases.find(entry => entry.pattern.test(body))
  if (!alias) return { status: 'rejected', reason: 'unsupported-option' }
  const matched = body.match(alias.pattern)[0]
  const remainder = body.slice(matched.length).replace(/^\s*[:：]\s*/, '').trim()
  const percent = matched.includes('%') || remainder.includes('%')
  if (percent !== alias.option.endsWith('_PCT')) return { status: 'manual-review', option: alias.option, reason: 'missing-or-invalid-unit' }
  const tokens = [...remainder.matchAll(/[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?/g)]
  const residue = remainder.replace(/[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?/g, '').trim()
  if (!tokens.length || !/^[+\s/]*$/.test(residue)) return { status: 'manual-review', option: alias.option, reason: 'missing-or-unreadable-value' }
  const values = tokens.map(token => Number(token[0].replace(/[,%]/g, '')))
  const stats = alias.option.includes('+') ? matched.toUpperCase().replace(/\s/g, '').split('+') : [alias.option]
  if (values.length !== stats.length && !(stats.length === 2 && values.length === 1)) {
    return { status: 'manual-review', option: alias.option, reason: 'ambiguous-values' }
  }
  const displayed = Object.fromEntries(stats.map((stat, index) => [stat, values[values.length === 1 ? 0 : index]]))
  return { status: 'parsed', option: alias.option, stage: tiers[0] ?? null, displayed }
}

function validateLine(parsed, data) {
  if (parsed.status !== 'parsed') return parsed
  if (!data.flame_options.includes(parsed.option)) return { ...parsed, status: 'rejected', reason: 'option-unavailable' }
  const tables = data.flame_values.filter(row => row?.option === parsed.option)
  if (!tables.length) return { ...parsed, status: 'rejected', reason: 'option-unavailable' }
  if (tables.length !== 1 || !Array.isArray(tables[0].values)) return { ...parsed, status: 'manual-review', reason: 'missing-option-values' }
  const available = tables[0].values.filter(row => row && validEquipmentLine({ option: parsed.option, stage: row.stage }, 'current_flames')
    && Number.isInteger(row.stage) && data.flame_stages.includes(row.stage))
  const candidates = available.filter(row => Array.isArray(row.values)
    && row.values.length === Object.keys(parsed.displayed).length
    && row.values.every(value => value && typeof value.stat === 'string')
    && new Set(row.values.map(value => value.stat)).size === row.values.length
    && row.values.every(({ stat, value }) => Number.isFinite(value) && Object.hasOwn(parsed.displayed, stat)
      // Match the existing editor's two-decimal display, never a replicated flame formula.
      && Number(value.toFixed(2)) === parsed.displayed[stat]))
  if (parsed.stage !== null) {
    if (!available.some(row => row.stage === parsed.stage)) return { ...parsed, status: 'rejected', reason: 'tier-unavailable' }
    if (!candidates.some(row => row.stage === parsed.stage)) return { ...parsed, status: 'rejected', reason: 'tier-value-conflict' }
    return { ...parsed, status: 'accepted', inferred: false }
  }
  const stages = [...new Set(candidates.map(row => row.stage))]
  if (stages.length !== 1) return { ...parsed, status: 'manual-review', reason: stages.length ? 'ambiguous-tier' : 'value-unavailable', candidateStages: stages }
  return { ...parsed, status: 'accepted', stage: stages[0], inferred: true }
}

export function parseFlameCell(cell) {
  const icon = cell.words?.[0]
  const text = icon && /^(?!\d{2}$)[0-9£©®○●&[\]()OBCEGIl]{1,2}$/.test(icon.text)
    && Number.isFinite(icon.confidence) && icon.confidence < 60 && cell.text.startsWith(`${icon.text} `)
    ? cell.text.slice(icon.text.length).trimStart() : cell.text
  return parseFlameLine(text)
}

// Read ONLY positioned Bonus Stats evidence. Missing/aggregate stats never become flames.
export function extractFlamesFromLayout(layout, equipment, { options, offenseStat, acceptPartial = false } = {}) {
  const unresolved = reason => ({ status: 'unresolved', reason, flames: [], lines: [], updates: {} })
  const sections = layout.sections.filter(section => section.kind === 'bonusStats')
  if (!sections.length) return unresolved('bonus-stats-missing')
  if (sections.length === 1 && !sections[0].supported) return { ...unresolved('flames-unsupported'), status: 'unsupported' }
  if (sections.length !== 1 || sections[0].status === 'ambiguous') return unresolved('ambiguous-bonus-stats')
  const section = sections[0]
  if (section.layout?.mode === 'unresolved') return unresolved('unresolved-columns')
  let key
  try { key = flameOptionsContext(equipment, offenseStat).key }
  catch { return unresolved('unsupported-or-unresolved-equipment') }
  if (!options || options.key !== key) return unresolved('missing-or-stale-item-options')
  const data = options.data
  if (!Array.isArray(data?.flame_options) || !Array.isArray(data.flame_stages) || !Array.isArray(data.flame_values)) return unresolved('invalid-item-options')
  const cells = section.layout?.mode === 'two-column' ? section.layout.columns.flat() : section.rows.map(row => ({ text: row.text, bbox: row.bbox }))
  if (!cells.length) return unresolved('bonus-stats-empty')
  if (cells.length > LINE_FIELDS.current_flames.limit) return unresolved('too-many-flame-lines')
  const lines = cells.map(cell => {
    // A low-confidence standalone icon is missing tier evidence, not a trusted
    // digit. Explicit textual Tier/Stage markers are always validated unchanged.
    return { ...validateLine(parseFlameCell(cell), data), text: cell.text, bbox: cell.bbox }
  })
  const counts = new Map()
  for (const line of lines) if (line.option) counts.set(line.option, (counts.get(line.option) ?? 0) + 1)
  for (const line of lines) if (counts.get(line.option) > 1) { line.status = 'manual-review'; line.reason = 'duplicate-option' }
  const accepted = lines.filter(line => line.status === 'accepted').map(({ option, stage }) => ({ option, stage }))
  const flames = restoreEquipmentLines(accepted, 'current_flames')
  const complete = flames.length === lines.length
  return { status: complete ? 'accepted' : flames.length ? 'partial' : 'manual-review', flames, lines,
    updates: flames.length && (complete || acceptPartial) ? { currentFlames: flames } : {} }
}
