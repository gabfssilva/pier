// Builds the pier pi package into pi-package/dist: the host, the workflow runner and the pi extensions as Node
// bundles, the kit apps build against, and the app's web build. Run from the repo with `bun run build:package`.
import { execFileSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BunPlugin } from 'bun'
import { build } from 'esbuild'

const repo = join(import.meta.dirname, '..', '..')
const dist = join(repo, 'pi-package', 'dist')
// pi supplies these to extensions, so they stay out of the bundles.
const provided = ['@earendil-works/*', 'typebox']

const piCore: BunPlugin = {
  name: 'pi-core',
  setup(build) {
    build.onResolve({ filter: /^@earendil-works\/pi-coding-agent$/ }, () => ({
      path: join(import.meta.dirname, 'pi-core.ts'),
    }))
  },
}

rmSync(dist, { recursive: true, force: true })
// esbuild runs a native binary of its own, so the host loads it from the package's dependencies.
await bundle('host/src/main.ts', 'host.mjs', { external: ['esbuild'], plugins: [piCore] })
await bundle('host/src/workflows/runner.ts', 'runner.mjs')
await bundle('host/extension/pier.ts', 'worker.js', { external: provided })
await bundle('pi-package/src/extension.ts', 'extension.js', { external: provided })
await bundle('pi-package/src/launch-main.ts', 'launch.mjs')
await buildKit(join(dist, 'kit'))
execFileSync('bunx', ['expo', 'export', '--platform', 'web', '--output-dir', join(dist, 'app')], {
  cwd: join(repo, 'app'),
  stdio: 'inherit',
})

async function bundle(
  entry: string,
  out: string,
  options: { readonly external?: readonly string[]; readonly plugins?: readonly BunPlugin[] } = {},
) {
  const result = await Bun.build({
    entrypoints: [join(repo, entry)],
    outdir: dist,
    naming: out,
    target: 'node',
    format: 'esm',
    external: [...(options.external ?? [])],
    plugins: [...(options.plugins ?? [])],
  })
  if (!result.success) throw new AggregateError(result.logs, `Could not bundle ${entry}`)
}

/**
 * `@pier/app` and `@pi/ui` as an installed host's app builds import them: `app.js` and `ui.js`, each with its styles.
 * React stays out, so every app and its blocks share the one copy the package depends on.
 */
async function buildKit(kit: string) {
  await build({
    entryPoints: {
      'app-bundle': join(repo, 'app/src/ui/apps/runtime.tsx'),
      'ui-bundle': join(repo, 'app/src/ui/views/ui.ts'),
    },
    outdir: kit,
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    external: ['react', 'react/*', 'react-dom', 'react-dom/*'],
    loader: { '.png': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' },
    legalComments: 'none',
    logLevel: 'warning',
  })
  writeFileSync(join(kit, 'app.js'), "import './app-bundle.css'\nexport * from './app-bundle.js'\n")
  writeFileSync(join(kit, 'ui.js'), "import './ui-bundle.css'\nexport * from './ui-bundle.js'\n")
}
