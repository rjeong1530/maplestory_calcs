import { POTENTIAL_LABELS, LINE_FIELDS, validEquipmentLine, restoreEquipmentLines } from '../data/equipmentLines.js'
import { potentialOptionsContext } from './potentialOptions.js'
import { cleanTooltipHeading } from './layoutConfig.js'

const normalize = text => text.normalize('NFKC').replace(/[−–—]/g, '-').replace(/\s+/g, ' ').trim()
const labelKey = text => text.toLowerCase().replace(/[01|]/g, character => character === '0' ? 'o' : 'l')
  .replace(/[\s.%]/g, '')
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const extras = {
  ALL_STAT_PCT: ['All Stat'], MAX_HP_PCT: ['HP'], MAX_MP_PCT: ['MP'], ATT_PCT: ['ATT', 'Attack Power'],
  MAGIC_ATT_PCT: ['Magic ATT', 'Magic Attack Power', 'MATT'], BOSS_DAMAGE_PCT: ['Boss Monster Damage'],
  IED_PCT: ['Ignore Monster DEF', 'Ignore Monster Defense', 'Ignore Enemy DEF', 'Ignore Defense', 'IED'],
  CRIT_RATE_PCT: ['Critical Chance'], MESO_PCT: ['Mesos Obtained'], DROP_PCT: ['Item Drop Rate'],
  COOLDOWN_SEC: ['All Skill Cooldowns', 'All Skill Cooldown', 'Skill Cooldowns', 'Skill Cooldown', 'Cooldown'],
}
const aliases = Object.entries(POTENTIAL_LABELS).flatMap(([effect, label]) =>
  [...new Set([label.replace(/\s*%$/, ''), ...(extras[effect] ?? [])])].map(name => ({ effect, name, key: labelKey(name) })))

function rankToken(token) {
  const key = labelKey(token)
  return ['legendary', 'unique', 'epic', 'rare'].find(rank => rank === key) ?? null
}
function rankEvidence(text) {
  const clean = cleanTooltipHeading(normalize(text)).replace(/^\((.*)\)$|^\[(.*)\]$/, (_, round, square) => round ?? square).trim()
  const token = clean.match(/^(?:main\s+)?potential\s*\(\s*([^()]+)\s*\)$/i)?.[1]
    ?? clean.match(/^(?:main\s+)?potential\s*:\s*(\S+)$/i)?.[1]
    ?? clean.match(/^([^ ]+)\s+potential$/i)?.[1]
    ?? clean.match(/^(?:potential\s+rank|rank)\s*[:：]\s*(\S+)$/i)?.[1]
    ?? clean.match(/^(\S+)(?:\s+item)?$/i)?.[1]
  return token ? rankToken(token) : null
}
const isRankRow = text => /^(?:[([])?\s*(?:(?:potential\s+rank|rank)\s*[:：]\s*)?(?:legendary|unique|epic|rare)(?:\s+item)?\s*[)\]]?$/i.test(normalize(text))

// Parse syntax only; all corrections remain proposals until the API validates the exact line.
export function parsePotentialLine(text) {
  const invalid = reason => ({ status: 'invalid', reason })
  if (typeof text !== 'string' || !text.trim() || text.length > 300) return invalid('unreadable-line')
  const clean = normalize(text).replace(/^[=•·«*-]\s+/, '').replace(/\s+[|[\]]$/, '')
  const match = clean.match(/^(.*?)\s*[:：]?\s*([+-]?\s*[0-9OIil|]+(?:\.[0-9OIil|]+)?)\s*(%|secs?|seconds?|s)?\.?$/i)
  if (!match) return invalid('missing-or-invalid-value-unit')
  const label = match[1].replace(/[:：]\s*$/, '').trim()
  const exact = aliases.filter(alias => new RegExp(`^${escape(alias.name).replace(/ /g, '\\s+')}\\s*%?$`, 'i').test(label))
  const candidates = exact.length ? exact : aliases.filter(alias => alias.key === labelKey(label))
  const effects = [...new Set(candidates.map(alias => alias.effect))]
  if (effects.length !== 1) return invalid(effects.length ? 'ambiguous-effect' : 'unsupported-effect')
  const effect = effects[0]
  const unit = match[3] === '%' || (!match[3] && label.includes('%')) ? '%' : match[3] ? 'seconds' : null
  if (!unit || (label.includes('%') && unit !== '%')) return invalid('missing-or-invalid-value-unit')
  if ((effect === 'COOLDOWN_SEC') !== (unit === 'seconds')) return invalid('incorrect-unit')
  const number = match[2].replace(/\s/g, '').replace(/[Oo]/g, '0').replace(/[IiIl|]/g, '1')
  const value = Number(number)
  if (!validEquipmentLine({ effect, value }, 'current_potential')) return invalid('invalid-signed-value')
  return { status: 'parsed', effect, value, unit, corrected: !exact.length || /[OIil|]/i.test(match[2]) }
}

export function extractPotentialFromLayout(layout, equipment, { options } = {}) {
  const unsupportedSections = layout.sections.filter(section => section.kind === 'bonusPotential')
    .map(() => ({ kind: 'bonusPotential', reason: 'bonus-potential-unsupported' }))
  const result = (status, reason, extra = {}) => ({ status, reason, rank: null, lines: [], potential: [], updates: {}, unsupportedSections, ...extra })
  const sections = layout.sections.filter(section => section.kind === 'mainPotential')
  if (!sections.length) return result(unsupportedSections.length ? 'unsupported' : 'missing',
    unsupportedSections.length ? 'bonus-potential-only' : 'main-potential-missing')
  if (sections.length !== 1 || sections[0].status === 'ambiguous') return result('invalid', 'ambiguous-main-potential')
  const section = sections[0]
  if (/can['’]?t enhance/i.test(section.header.text)) return result('unsupported', 'potential-unsupported')
  const ranks = []
  const headerRank = rankEvidence(section.header.text)
  if (headerRank) ranks.push(headerRank)
  const rows = []
  for (let i = 0; i < section.rows.length; i++) {
    const row = section.rows[i], next = section.rows[i + 1]
    const height = row.bbox.y1 - row.bbox.y0
    if (next && !/[0-9]%?|\b(?:sec|seconds)\b/i.test(row.text)
      && next.bbox.y0 - row.bbox.y1 <= height * 2
      && Math.abs(next.bbox.x0 - row.bbox.x0) <= height * 2
      && parsePotentialLine(`${row.text} ${next.text}`).status === 'parsed') {
      rows.push({ ...row, text: `${row.text} ${next.text}`, bbox: { ...row.bbox, y1: next.bbox.y1, x1: Math.max(row.bbox.x1, next.bbox.x1) } })
      i++
    } else rows.push(row)
  }
  // A standalone rank immediately inside the main section is explicit rank evidence.
  if (rows[0] && isRankRow(rows[0].text)) ranks.push(rankEvidence(rows.shift().text))
  // The existing layout retains the item-rank banner above all enhancement sections.
  const firstHeaderY = Math.min(...layout.sections.map(entry => entry.header.bbox.y0))
  for (const row of layout.rows ?? []) {
    if (row.bbox.y1 > firstHeaderY) break
    if (/\bitem\s*[)\]]?$/i.test(row.text) && isRankRow(row.text)) ranks.push(rankEvidence(row.text))
  }
  const uniqueRanks = [...new Set(ranks.filter(Boolean))]
  if (uniqueRanks.length > 1) return result('invalid', 'conflicting-potential-ranks')
  const rank = uniqueRanks[0] ?? null
  if (!rank) return result('invalid', 'potential-rank-missing')
  if (rank !== 'legendary' || !section.supported) return result('unsupported', 'non-legendary-potential', { rank })
  if (!rows.length || rows.length > LINE_FIELDS.current_potential.limit) return result('invalid', rows.length ? 'too-many-potential-lines' : 'potential-lines-missing', { rank })
  let key
  try { key = potentialOptionsContext(equipment).key }
  catch { return result('unsupported', 'equipment-potential-unsupported', { rank }) }
  if (!options || options.key !== key) return result('invalid', 'missing-or-stale-item-options', { rank })
  const data = options.data?.potential
  if (data?.available === false) return result('unsupported', 'potential-table-unavailable', { rank })
  if (data?.available !== true || !Array.isArray(data.effects) || !Array.isArray(data.values_by_line)) return result('invalid', 'invalid-item-options', { rank })
  const lines = rows.map((row, index) => {
    const parsed = parsePotentialLine(row.text)
    const line = { ...parsed, position: index + 1, text: row.text, bbox: row.bbox }
    if (line.status !== 'parsed') return line
    const tables = data.values_by_line.filter(entry => entry?.line === index + 1)
    const available = tables.length === 1 ? tables[0].values?.[line.effect] : null
    if (!data.effects.includes(line.effect) || !Array.isArray(available) || !available.some(value => Number.isFinite(value) && value === line.value)) {
      return { ...line, status: 'invalid', reason: 'value-unavailable-for-line' }
    }
    return { ...line, status: 'accepted' }
  })
  // Never drop an invalid row and shift later rolls into a different line position.
  if (lines.some(line => line.status !== 'accepted')) return result('invalid', 'potential-lines-invalid', { rank, lines })
  const potential = restoreEquipmentLines(lines.map(({ effect, value }) => ({ effect, value })), 'current_potential')
  return result('accepted', null, { rank, lines, potential, updates: { currentPotential: potential } })
}
