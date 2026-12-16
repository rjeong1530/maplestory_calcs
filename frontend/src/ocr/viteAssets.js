// Build/dev-only module. Binary assets come from the lockfile, not a CDN or git.
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { OCR_ASSET_DIRECTORY } from './assets.js'

const require = createRequire(import.meta.url)
export function ocrAssetFiles() {
  const packageRoot = name => dirname(require.resolve(`${name}/package.json`))
  const core = packageRoot('tesseract.js-core')
  const files = new Map([
    ['worker.min.js', join(packageRoot('tesseract.js'), 'dist/worker.min.js')],
    ['lang/eng.traineddata.gz', join(packageRoot('@tesseract.js-data/eng'), '4.0.0_best_int/eng.traineddata.gz')],
    ['LICENSE-tesseract.txt', join(packageRoot('tesseract.js'), 'LICENSE.md')],
    ['LICENSE-core.txt', join(core, 'LICENSE')],
    ['worker.min.js.LICENSE.txt', join(packageRoot('tesseract.js'), 'dist/worker.min.js.LICENSE.txt')],
    ['THIRD_PARTY.txt', fileURLToPath(new URL('./licenses/THIRD_PARTY.txt', import.meta.url))],
  ])
  // Include every core variant; the pinned worker selects SIMD support at runtime.
  for (const variant of ['', '-lstm', '-simd', '-simd-lstm', '-relaxedsimd', '-relaxedsimd-lstm']) {
    for (const suffix of ['.wasm', '.wasm.js']) {
      const name = `tesseract-core${variant}${suffix}`
      files.set(`core/${name}`, join(core, name))
    }
  }
  return files
}

export default function ocrAssets() {
  let base
  return {
    name: 'local-ocr-assets',
    configResolved(config) { base = config.base },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith(`${base}${OCR_ASSET_DIRECTORY}/`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
          if (req.url.split('?')[0].endsWith('.gz')) res.setHeader('Content-Type', 'application/gzip')
        }
        next()
      })
    },
    configureServer(server) {
      const files = ocrAssetFiles()
      const prefix = `${base}${OCR_ASSET_DIRECTORY}/`
      server.middlewares.use(async (req, res, next) => {
        const path = req.url?.split('?')[0]
        if (!path?.startsWith(prefix)) return next()
        const file = files.get(path.slice(prefix.length))
        if (!file) { res.statusCode = 404; res.end(); return }
        try {
          const bytes = await readFile(file)
          res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm'
            : file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream')
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
          res.end(bytes)
        } catch (error) { next(error) }
      })
    },
    async generateBundle() {
      for (const [name, file] of ocrAssetFiles()) {
        this.emitFile({ type: 'asset', fileName: `${OCR_ASSET_DIRECTORY}/${name}`, source: await readFile(file) })
      }
    },
  }
}
