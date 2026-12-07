export const MAX_OCR_PIXELS = 4_194_304
export const MAX_OCR_DIMENSION = 4096
const MAX_ENCODED_BYTES = 16 * 1024 * 1024

// Accept only an already bounded local canvas, never URLs/IMG elements or raw files.
// The future file/crop UI owns decoding limits and releases its own canvas.
export async function encodeCanvas(canvas) {
  const isCanvas = (typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement)
    || (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas)
  if (!isCanvas) throw new TypeError('OCR requires a local canvas.')
  if (!canvas.width || !canvas.height || canvas.width > MAX_OCR_DIMENSION
    || canvas.height > MAX_OCR_DIMENSION || canvas.width * canvas.height > MAX_OCR_PIXELS) {
    throw new RangeError('Crop or resize the image before recognition (maximum 4 megapixels and 4096 pixels per side).')
  }
  let blob
  try {
    blob = typeof canvas.convertToBlob === 'function'
      ? await canvas.convertToBlob({ type: 'image/png' })
      : await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
  } catch { throw new Error('Could not read the local canvas.') }
  if (!blob || blob.size > MAX_ENCODED_BYTES) throw new Error('Could not encode a bounded OCR image.')
  return new Uint8Array(await blob.arrayBuffer())
}
