// Synthetic OCR only; these are NOT transcriptions of verified game screenshots.
export function tooltipFixture({ scale = 1, offsetX = 0, offsetY = 0, bonus = true, potential = true, unsupported = true, twoColumns = true } = {}) {
  const words = []
  let y = 10
  function cell(text, x = 10, confidence = 96) {
    for (const token of text.split(' ')) {
      const width = token.length * 6
      words.push({ text: token, confidence, bbox: {
        x0: offsetX + x * scale, x1: offsetX + (x + width) * scale,
        y0: offsetY + y * scale, y1: offsetY + (y + 12) * scale,
      } })
      x += width + 4
    }
  }
  function line(text) { cell(text); y += 22 }
  line('Arcane Umbra Knight Gloves')
  line('(Legendary Item)')
  line('★ ★ ★ ☆ ☆')
  line('REQ JOB : Warrior')
  line('REQ LEV : 200')
  line('Equipment Type: Gloves')
  if (bonus) {
    line('Expanded Bonus Stats')
    cell('STR +32'); if (twoColumns) cell('DEX +16', 230); y += 22
    cell('Attack +5'); if (twoColumns) cell('All Stats +3%', 230); y += 22
  }
  if (potential) { line('Main Potential'); line('STR +12%'); line('All Stats +9%') }
  if (unsupported) { line('Bonus Potential'); line('STR +6%'); line('Attack +10') }
  return { text: words.map(word => word.text).join(' '), confidence: 96, words }
}
