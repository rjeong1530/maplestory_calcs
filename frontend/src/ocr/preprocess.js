import { MAX_OCR_DIMENSION, MAX_OCR_PIXELS } from './canvas.js'
import { enlargePixels } from './resample.js'

export const DEFAULT_PREPROCESSING = Object.freeze({ scale: 1, grayscale: false, contrast: 1, invert: false, threshold: null, smoothing: false })

export function tooltipPreprocessing(width, height) {
  const fit = Math.min(2, MAX_OCR_DIMENSION / width, MAX_OCR_DIMENSION / height, Math.sqrt(MAX_OCR_PIXELS / (width * height)))
  return { scale: fit < 2 ? fit * 0.999 : fit, smoothing: true, grayscale: true, invert: true }
}

export function cropRegion(width, height, region = { x: 0, y: 0, width, height }) {
  if (!region || !['x', 'y', 'width', 'height'].every(key => Number.isInteger(region[key]))
    || region.x < 0 || region.y < 0 || region.width < 1 || region.height < 1
    || region.x + region.width > width || region.y + region.height > height) {
    throw new Error('The crop must be a nonempty rectangle inside the original image.')
  }
  return { x: region.x, y: region.y, width: region.width, height: region.height }
}

export function splitColumns(region, count = 1) {
  if (!Number.isInteger(count) || count < 1 || count > 8 || count > region.width) {
    throw new Error('Choose between 1 and 8 nonempty columns.')
  }
  return Array.from({ length: count }, (_, i) => {
    const left = Math.floor(region.width * i / count)
    const right = Math.floor(region.width * (i + 1) / count)
    return { ...region, x: region.x + left, width: right - left }
  })
}

export function preprocessingPlan(width, height, { region, columns = 1, ...settings } = {}) {
  const options = { ...DEFAULT_PREPROCESSING, ...settings }
  if (!Number.isFinite(options.scale) || options.scale < 0.25 || options.scale > 4
    || !Number.isFinite(options.contrast) || options.contrast < 0 || options.contrast > 3
    || typeof options.grayscale !== 'boolean' || typeof options.invert !== 'boolean' || typeof options.smoothing !== 'boolean'
    || (options.threshold !== null && (!Number.isInteger(options.threshold) || options.threshold < 0 || options.threshold > 255))) {
    throw new Error('Invalid preprocessing settings.')
  }
  return splitColumns(cropRegion(width, height, region), columns).map(source => {
    const targetWidth = Math.max(1, Math.round(source.width * options.scale))
    const targetHeight = Math.max(1, Math.round(source.height * options.scale))
    if (targetWidth > MAX_OCR_DIMENSION || targetHeight > MAX_OCR_DIMENSION || targetWidth * targetHeight > MAX_OCR_PIXELS) {
      throw new Error('Crop, split columns, or reduce scale to stay within the 4 megapixel OCR limit.')
    }
    return { source, width: targetWidth, height: targetHeight, options,
      scaleX: targetWidth / source.width, scaleY: targetHeight / source.height }
  })
}

// One in-place pass; alpha is composited on white before transformations.
export function transformPixels(pixels, options) {
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3] / 255
    let r = pixels[i] * alpha + 255 * (1 - alpha)
    let g = pixels[i + 1] * alpha + 255 * (1 - alpha)
    let b = pixels[i + 2] * alpha + 255 * (1 - alpha)
    if (options.grayscale || options.threshold !== null) r = g = b = 0.2126 * r + 0.7152 * g + 0.0722 * b
    r = Math.max(0, Math.min(255, (r - 128) * options.contrast + 128))
    g = Math.max(0, Math.min(255, (g - 128) * options.contrast + 128))
    b = Math.max(0, Math.min(255, (b - 128) * options.contrast + 128))
    if (options.invert) { r = 255 - r; g = 255 - g; b = 255 - b }
    if (options.threshold !== null) r = g = b = r >= options.threshold ? 255 : 0
    pixels[i] = r; pixels[i + 1] = g; pixels[i + 2] = b; pixels[i + 3] = 255
  }
}

export function drawProcessed(canvas, bitmap, plan) {
  const { source, options } = plan
  if (options.smoothing && plan.width >= source.width && plan.height >= source.height
    && (plan.width > source.width || plan.height > source.height)) {
    canvas.width = source.width; canvas.height = source.height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('Canvas processing is unavailable in this browser.')
    context.fillStyle = 'white'; context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, source.x, source.y, source.width, source.height, 0, 0, source.width, source.height)
    const original = context.getImageData(0, 0, source.width, source.height)
    canvas.width = plan.width; canvas.height = plan.height
    const image = context.createImageData(plan.width, plan.height)
    enlargePixels(original, image)
    transformPixels(image.data, options)
    context.putImageData(image, 0, 0)
    return
  }
  canvas.width = plan.width
  canvas.height = plan.height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('Canvas processing is unavailable in this browser.')
  context.fillStyle = 'white'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.imageSmoothingEnabled = options.smoothing
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, source.x, source.y, source.width, source.height, 0, 0, canvas.width, canvas.height)
  if (options.grayscale || options.contrast !== 1 || options.invert || options.threshold !== null) {
    const image = context.getImageData(0, 0, canvas.width, canvas.height)
    transformPixels(image.data, options)
    context.putImageData(image, 0, 0)
  }
}
