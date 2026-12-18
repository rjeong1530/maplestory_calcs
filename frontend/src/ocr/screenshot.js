export const MAX_SCREENSHOT_BYTES = 12 * 1024 * 1024
export const MAX_DECODED_PIXELS = 16_777_216
export const MAX_DECODED_DIMENSION = 8192
export const SCREENSHOT_ACCEPT = 'image/png,image/jpeg'
const aborted = () => new DOMException('Screenshot input cancelled.', 'AbortError')

export function validateDimensions(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || width > MAX_DECODED_DIMENSION || height > MAX_DECODED_DIMENSION || width * height > MAX_DECODED_PIXELS) {
    throw new Error('Use an image up to 16 megapixels and 8192 pixels per side.')
  }
  return { width, height }
}

// Inspect dimensions BEFORE asking the browser to allocate decoded pixels.
// Deliberately limited to still PNG/JPEG; SVG, GIF and other formats are rejected.
export function inspectScreenshot(bytes, mime) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const invalid = () => { throw new Error('Choose a valid still PNG or JPEG screenshot.') }
  if (mime === 'image/png') {
    if (bytes.length < 33 || ![137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n)) invalid()
    if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) invalid()
    const size = validateDimensions(view.getUint32(16), view.getUint32(20))
    let offset = 8
    while (offset + 12 <= bytes.length) {
      const length = view.getUint32(offset)
      const type = view.getUint32(offset + 4)
      if (length > bytes.length - offset - 12 || type === 0x6163544c) invalid() // acTL/APNG
      offset += 12 + length
      if (type === 0x49454e44) return size
    }
    invalid()
  }
  if (mime === 'image/jpeg') {
    if (bytes[0] !== 255 || bytes[1] !== 216) invalid()
    let offset = 2
    let size = null
    while (offset < bytes.length) {
      if (bytes[offset++] !== 255) invalid()
      while (bytes[offset] === 255) offset++
      const marker = bytes[offset++]
      if (marker === 0xd9 || offset + 2 > bytes.length) invalid()
      const length = view.getUint16(offset)
      if (length < 2 || offset + length > bytes.length) invalid()
      if (marker === 0xda) { if (size) return size; invalid() }
      // Baseline/progressive JPEG only. Other coding modes are not screenshot inputs.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        if (![0xc0, 0xc2].includes(marker) || size || length < 8) invalid()
        size = validateDimensions(view.getUint16(offset + 5), view.getUint16(offset + 3))
      }
      offset += length
    }
  }
  invalid()
}

// OCR needs the encoded pixel values; browser color management can change small glyphs.
export async function decodeScreenshot(file, { signal, decode = blob => createImageBitmap(blob, { colorSpaceConversion: 'none' }) } = {}) {
  if (!(file instanceof Blob) || !['image/png', 'image/jpeg'].includes(file.type)) {
    throw new Error('Choose a PNG or JPEG screenshot.')
  }
  if (!file.size || file.size > MAX_SCREENSHOT_BYTES) throw new Error('Choose an image no larger than 12 MiB.')
  if (signal?.aborted) throw aborted()
  const dimensions = inspectScreenshot(new Uint8Array(await file.arrayBuffer()), file.type)
  if (signal?.aborted) throw aborted()
  let bitmap
  try { bitmap = await decode(file) }
  catch { if (signal?.aborted) throw aborted(); throw new Error('This screenshot could not be decoded.') }
  try {
    if (signal?.aborted) throw aborted()
    validateDimensions(bitmap.width, bitmap.height)
    // JPEG EXIF orientation may swap dimensions; area and bounds must still match.
    if (!((bitmap.width === dimensions.width && bitmap.height === dimensions.height)
      || (file.type === 'image/jpeg' && bitmap.width === dimensions.height && bitmap.height === dimensions.width))) {
      throw new Error('The decoded image dimensions do not match its header.')
    }
    return bitmap
  } catch (error) { bitmap.close(); throw error }
}

export function screenshotFromTransfer(transfer) {
  const files = Array.from(transfer?.files ?? [])
  if (files.length !== 1) throw new Error('Choose one screenshot at a time.')
  return files[0]
}
