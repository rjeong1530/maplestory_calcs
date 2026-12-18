// Catmull-Rom bicubic enlargement for opaque, white-composited OCR pixels.
// Native Canvas interpolation varies by browser even with smoothingQuality='high'.
const weight = value => {
  const x = Math.abs(value)
  return x < 1 ? 1.5 * x ** 3 - 2.5 * x ** 2 + 1 : x < 2 ? -.5 * x ** 3 + 2.5 * x ** 2 - 4 * x + 2 : 0
}

export function enlargePixels(input, output) {
  const xs = new Int32Array(output.width * 4), weights = new Float64Array(output.width * 4)
  for (let x = 0; x < output.width; x++) {
    const at = (x + .5) * input.width / output.width - .5, start = Math.floor(at) - 1
    for (let k = 0; k < 4; k++) {
      xs[x * 4 + k] = Math.max(0, Math.min(input.width - 1, start + k)) * 4
      weights[x * 4 + k] = weight(at - start - k)
    }
  }
  // Cache only four scanlines, not an intermediate full-size image.
  const cache = Array.from({ length: 4 }, () => ({ y: -1, data: new Float64Array(output.width * 3) }))
  const row = y => {
    const cached = cache[y % 4]
    if (cached.y === y) return cached.data
    cached.y = y
    for (let x = 0; x < output.width; x++) for (let channel = 0; channel < 3; channel++) {
      let sum = 0
      for (let k = 0; k < 4; k++) sum += input.data[y * input.width * 4 + xs[x * 4 + k] + channel] * weights[x * 4 + k]
      cached.data[x * 3 + channel] = sum
    }
    return cached.data
  }
  for (let y = 0; y < output.height; y++) {
    const at = (y + .5) * input.height / output.height - .5, start = Math.floor(at) - 1
    const rows = [], coefficients = []
    for (let k = 0; k < 4; k++) {
      rows.push(row(Math.max(0, Math.min(input.height - 1, start + k))))
      coefficients.push(weight(at - start - k))
    }
    for (let x = 0; x < output.width; x++) {
      const index = (y * output.width + x) * 4
      for (let channel = 0; channel < 3; channel++) {
        let sum = 0
        for (let k = 0; k < 4; k++) sum += rows[k][x * 3 + channel] * coefficients[k]
        output.data[index + channel] = sum
      }
      output.data[index + 3] = 255
    }
  }
}
