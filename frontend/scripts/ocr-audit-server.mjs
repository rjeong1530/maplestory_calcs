// Test-only production mode for the existing screenshot regression harnesses.
import { build, createServer, preview } from 'vite'
import { join } from 'node:path'

export async function auditServer(root, temporary, fixture) {
  if (process.env.OCR_PRODUCTION !== '1') {
    const server = await createServer({ root, configFile: join(root, 'vite.config.js'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, open: false } })
    await server.listen()
    return server
  }
  const outDir = join(temporary, 'dist')
  await build({ root, configFile: join(root, 'vite.config.js'), logLevel: 'warn',
    build: { outDir, emptyOutDir: true, rollupOptions: { input: join(root, 'scripts/fixtures', fixture) } } })
  return preview({ root, configFile: join(root, 'vite.config.js'), logLevel: 'warn', build: { outDir },
    preview: { host: '127.0.0.1', port: 4174, strictPort: true, open: false } })
}
