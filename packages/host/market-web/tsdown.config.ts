import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { defineConfig } from 'tsdown'

export default defineConfig(({ env }) => {
  const face = env?.DSH_BUILD_FACE
  if (face !== undefined && face !== 'host' && face !== 'client') {
    throw new Error('market-web：DSH_BUILD_FACE 必须为 host 或 client。')
  }
  const host = {
    entry: ['lib/types/index.js'],
    outDir: 'lib',
    platform: 'node' as const,
    format: ['esm' as const],
    target: 'es2024',
    dts: false,
    clean: false,
    fixedExtension: false,
  }
  const client = {
    entry: { app: 'lib/types/web/index.js' },
    outDir: 'lib/frontend',
    platform: 'browser' as const,
    format: ['esm' as const],
    target: 'es2024',
    dts: false,
    clean: false,
    fixedExtension: false,
    noExternal: [/.*/],
    hooks: {
      async 'build:done'() {
        const destination = join(import.meta.dirname, 'lib/frontend')
        await mkdir(destination, { recursive: true })
        await Promise.all(['index.html', 'styles.css', 'indicator-styles.css', 'NOTICE.txt'].map(file => copyFile(join(import.meta.dirname, 'src/web', file), join(destination, file))))
      },
    },
  }
  if (face === 'host') return host
  if (face === 'client') return client
  return [host, client]
})
