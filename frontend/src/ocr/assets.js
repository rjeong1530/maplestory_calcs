// Change this namespace whenever any pinned asset changes (also isolates the language cache).
export const OCR_ASSET_DIRECTORY = 'ocr/tesseract-7.0.0-core-7.0.0-eng-1.0.0'

export function ocrAssetPaths(base = import.meta.env?.BASE_URL ?? '/', origin = globalThis.location?.href) {
  const root = new URL(`${base.replace(/\/?$/, '/')}${OCR_ASSET_DIRECTORY}/`, origin)
  return {
    workerPath: new URL('worker.min.js', root).href,
    corePath: new URL('core/', root).href,
    langPath: new URL('lang', root).href,
    cachePath: OCR_ASSET_DIRECTORY,
  }
}
