export function unionBoxes(items) {
  if (!items.length) return null
  return { x0: Math.min(...items.map(item => item.bbox.x0)), y0: Math.min(...items.map(item => item.bbox.y0)),
    x1: Math.max(...items.map(item => item.bbox.x1)), y1: Math.max(...items.map(item => item.bbox.y1)) }
}
export function validBox(box) {
  return box && ['x0', 'y0', 'x1', 'y1'].every(key => Number.isFinite(box[key]) && box[key] >= 0)
    && box.x1 > box.x0 && box.y1 > box.y0
}
const middle = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
export function textGroup(words) {
  return { text: words.map(word => word.text).join(' '), bbox: unionBoxes(words), words,
    confidence: words.length && words.every(word => Number.isFinite(word.confidence))
      ? Math.min(...words.map(word => word.confidence)) : null }
}

export function groupRows(words, config) {
  const rows = []
  for (const word of [...words].sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0)) {
    const row = rows.findLast(candidate => {
      // A tall cursor/border glyph must not expand a row into the next heading.
      const y0 = middle(candidate.words.map(entry => entry.bbox.y0))
      const y1 = middle(candidate.words.map(entry => entry.bbox.y1))
      const overlap = Math.min(y1, word.bbox.y1) - Math.max(y0, word.bbox.y0)
      return overlap / Math.min(y1 - y0, word.bbox.y1 - word.bbox.y0) >= config.rowOverlap
    })
    if (row) { row.words.push(word); row.bbox = unionBoxes(row.words) }
    else rows.push({ bbox: word.bbox, words: [word] })
  }
  return rows.map(row => {
    const sorted = row.words.sort((a, b) => a.bbox.x0 - b.bbox.x0)
    const height = middle(sorted.map(word => word.bbox.y1 - word.bbox.y0))
    const chunks = []
    for (const word of sorted) {
      const previous = chunks.at(-1)
      if (!previous || word.bbox.x0 - previous.at(-1).bbox.x1 > height * config.cellGapHeights) chunks.push([word])
      else previous.push(word)
    }
    return { ...textGroup(sorted), cells: chunks.map(textGroup) }
  }).sort((a, b) => a.bbox.y0 - b.bbox.y0)
}

// Infer a shared gutter only when multiple rows independently support it.
// Otherwise preserve row cells without guessing a column boundary.
export function sectionColumns(rows, config) {
  // Long labels can close the visual gutter. Split only after a complete numeric
  // value and before another stat label (possibly preceded by its tier icon).
  rows = rows.map(row => {
    if (row.cells.length !== 1 || !row.words?.length) return row
    const words = row.words
    const starts = []
    for (let i = 1; i < words.length; i++) {
      if (!/^[+]?[0-9]+%?$/.test(words[i - 1].text)) continue
      if (/^(?:STR|DEX|INT|LUK|All|Attack|Magic|Boss|Max)\b/i.test(words[i].text)) starts.push(i)
      else if (/^\S{1,2}$/.test(words[i].text) && /^(?:STR|DEX|INT|LUK|All|Attack|Magic|Boss|Max)\b/i.test(words[i + 1]?.text ?? '')) starts.push(i)
    }
    if (starts.length !== 1) return row
    return { ...row, cells: [textGroup(words.slice(0, starts[0])), textGroup(words.slice(starts[0]))] }
  })
  const pairs = rows.filter(row => row.cells.length === 2)
  if (pairs.length >= config.minimumColumnRows) {
    const left = Math.max(...pairs.map(row => row.cells[0].bbox.x1))
    const right = Math.min(...pairs.map(row => row.cells[1].bbox.x0))
    if (right > left) {
      const divider = (left + right) / 2
      const columns = [[], []]
      for (const row of rows) for (const cell of row.cells) {
        if (cell.bbox.x0 < divider && cell.bbox.x1 > divider) return { mode: 'unresolved', columns: [], divider: null }
        columns[cell.bbox.x1 <= divider ? 0 : 1].push(cell)
      }
      return { mode: 'two-column', columns, divider }
    }
  }
  return { mode: rows.some(row => row.cells.length > 1) ? 'unresolved' : 'single-column',
    columns: rows.some(row => row.cells.length > 1) ? [] : [rows.map(row => row.cells[0])], divider: null }
}
