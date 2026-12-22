import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Effect } from 'effect'

/** A built app: its script and styles, or what kept it from building, shown in place of the page. */
export type Bundle = { readonly js: string; readonly css: string }

/**
 * Where `@pier/app` and `@pi/ui` come from, and the one copy of React every app and its blocks share: the prebundled
 * kit the pi package ships, which its launcher points `PIER_APP_KIT` at, or the repo's sources.
 */
function aliases() {
  const kit = process.env.PIER_APP_KIT
  const app = fileURLToPath(new URL('../../../app/', import.meta.url))
  const { entries, from } =
    kit === undefined
      ? {
          entries: { '@pier/app': join(app, 'src/ui/apps/runtime.tsx'), '@pi/ui': join(app, 'src/ui/views/ui.ts') },
          from: join(app, 'package.json'),
        }
      : { entries: { '@pier/app': join(kit, 'app.js'), '@pi/ui': join(kit, 'ui.js') }, from: join(kit, 'app.js') }
  const require = createRequire(from)
  return {
    ...entries,
    react: dirname(require.resolve('react/package.json')),
    'react-dom': dirname(require.resolve('react-dom/package.json')),
  }
}

const ENTRY = `import App from './App.tsx'
import { mount } from '@pier/app'
mount(App)
`

/** Bundles the app in `folder` for the browser: its `App.tsx`, React, the blocks and the API client. */
export const buildApp = Effect.fn('buildApp')(function* (folder: string) {
  const esbuild = yield* Effect.promise(() => import('esbuild'))
  return yield* Effect.tryPromise({
    try: () =>
      esbuild.build({
        stdin: { contents: ENTRY, resolveDir: folder, sourcefile: 'main.tsx', loader: 'tsx' },
        absWorkingDir: folder,
        bundle: true,
        write: false,
        outdir: folder,
        entryNames: 'app',
        format: 'esm',
        platform: 'browser',
        target: 'es2022',
        jsx: 'automatic',
        minify: true,
        legalComments: 'none',
        alias: aliases(),
        define: { 'process.env.NODE_ENV': '"production"' },
        loader: { '.png': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' },
        logLevel: 'silent',
      }),
    catch: (cause) => cause,
  }).pipe(
    Effect.map(
      (result): Bundle => ({
        js: result.outputFiles.find((file) => file.path.endsWith('.js'))?.text ?? '',
        css: result.outputFiles.find((file) => file.path.endsWith('.css'))?.text ?? '',
      }),
    ),
    Effect.catch((cause) => Effect.succeed(failedBundle(describeBuildFailure(cause)))),
  )
})

/** A bundle that shows why the app can't run, where the app would be. */
export function failedBundle(message: string, title = 'The app did not build'): Bundle {
  return {
    js: `const root = document.getElementById('root')
const title = document.createElement('p')
title.textContent = ${JSON.stringify(title)}
title.style.cssText = 'margin: 0 0 8px; font-weight: 500'
const text = document.createElement('pre')
text.textContent = ${JSON.stringify(message)}
text.style.cssText = 'margin: 0; white-space: pre-wrap; font: 12px/20px ui-monospace, SFMono-Regular, Menlo, monospace; color: rgba(0,0,0,0.61)'
root.replaceChildren(title, text)
`,
    css: '',
  }
}

function describeBuildFailure(cause: unknown): string {
  if (typeof cause === 'object' && cause !== null && 'errors' in cause && Array.isArray(cause.errors)) {
    return cause.errors.map(describeMessage).join('\n')
  }
  return cause instanceof Error ? cause.message : String(cause)
}

function describeMessage(message: unknown): string {
  if (typeof message !== 'object' || message === null) return String(message)
  const text = 'text' in message && typeof message.text === 'string' ? message.text : 'error'
  const location = 'location' in message ? message.location : null
  if (typeof location !== 'object' || location === null) return text
  const file = 'file' in location && typeof location.file === 'string' ? location.file : ''
  const line = 'line' in location && typeof location.line === 'number' ? location.line : 0
  return `${file}:${line}: ${text}`
}
