// Test-build substitution only. Production always uses the real lazy OCR session.
export function createOcrSession() {
  let closed = false
  return {
    get closed() { return closed }, cancel() {}, close() { closed = true },
    async recognize(_canvas, { signal, onProgress }) {
      window.reviewRecognitions++
      onProgress?.({ status: 'recognizing synthetic fixture', progress: 0.5 })
      if (window.reviewPending) await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
      let y = 20
      const words = window.reviewLines.flatMap(text => {
        let x = 20
        const row = text.split(' ').map(text => {
          const word = { text, confidence: 95, bbox: { x0: x, y0: y, x1: x + text.length * 5, y1: y + 12 } }
          x += text.length * 5 + 4
          return word
        })
        y += 25
        return row
      })
      return { words }
    },
  }
}
