// What an app's folder holds and what its server sends, as pure functions of the app.
import { deflateSync } from 'node:zlib'
import type { ProjectColor, View } from '@pier/protocol'
import { AppScope as AppScopeSchema, ProjectColor as ProjectColorSchema, ThreadId } from '@pier/protocol'
import { Schema } from 'effect'

/** `app.json`: the app's name and colour, the thread it came from, and what it may ask pier for. */
export const AppManifest = Schema.Struct({
  name: Schema.String,
  color: ProjectColorSchema,
  from: Schema.optionalKey(Schema.NullOr(Schema.Struct({ thread: ThreadId, title: Schema.String }))),
  scopes: Schema.optionalKey(Schema.Array(AppScopeSchema)),
  /** Unix milliseconds. */
  createdAt: Schema.optionalKey(Schema.Number),
})
export type AppManifest = typeof AppManifest.Type

export const MANIFEST_FILE = 'app.json'
export const ENTRY_FILE = 'App.tsx'

export const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(AppManifest))

/** A folder name for an app called `name` that none of `taken` has: `CI time by job` is `ci-time-by-job`. */
export function slugOf(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48)
      .replace(/-+$/, '') || 'app'
  if (!taken.has(base)) return base
  let n = 2
  while (taken.has(`${base}-${n}`)) n += 1
  return `${base}-${n}`
}

/** True for a name an app's folder can have; anything else in a URL is not an app. */
export function isAppId(value: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(value)
}

/** The files Save as app writes: the view's content, the page that shows it, and the notes pi reads to edit it. */
export function viewAppFiles(input: {
  readonly name: string
  readonly color: ProjectColor
  readonly thread: ThreadId
  readonly threadTitle: string
  readonly viewId: string
  readonly view: View
  readonly createdAt: number
}): Readonly<Record<string, string>> {
  const manifest: AppManifest = {
    name: input.name,
    color: input.color,
    from: { thread: input.thread, title: input.threadTitle },
    scopes: ['view.read'],
    createdAt: input.createdAt,
  }
  return {
    [MANIFEST_FILE]: `${JSON.stringify(manifest, null, 2)}\n`,
    [ENTRY_FILE]: viewAppSource(input.thread, input.viewId, input.view),
    'AGENTS.md': AGENTS_NOTES,
  }
}

function viewAppSource(thread: string, viewId: string, view: View): string {
  return `import { useCall } from '@pier/app'
import { type View, ViewPage } from '@pi/ui'

// The view as pi last showed it in its thread. SAVED, the copy from when the app was made, shows until the thread
// answers, and whenever the thread is gone.
const SOURCE = { thread: ${JSON.stringify(thread)}, view: ${JSON.stringify(viewId)} }

const SAVED: View = ${JSON.stringify(view, null, 2)}

export default function App() {
  const latest = useCall('view.read', SOURCE, { every: 5000 })
  return <ViewPage view={latest.data ?? SAVED} />
}
`
}

/** What pi reads when the user edits an app with it. */
export const AGENTS_NOTES = `# A pier app

This folder is a pier app: a page written in TypeScript and React that pier builds and serves on its own origin. pier
shows it on its Apps page, and with Install on phone any device in the user's tailnet can open it and add it to its home
screen.

- \`App.tsx\` default-exports the page's component. pier bundles it with esbuild whenever a file here changes; there is no
  build step to run and no package to install. Imports resolve to \`react\`, \`react-dom\`, \`@pi/ui\` and \`@pier/app\`, and to
  files in this folder (\`.ts\`, \`.tsx\`, \`.json\`, \`.css\`).
- \`app.json\` names the app (\`name\`), its colour (\`coral\`, \`blue\`, \`amber\`, \`teal\` or \`violet\`) and its \`scopes\`: the
  methods of the app API the page may call. Add a scope before calling its method.
- The page runs sandboxed: it reaches nothing but its own server, so fetch other sites through the app API only.

## @pi/ui

The blocks pier draws views with. \`ViewPage\` draws a whole \`View\` (\`{ title?, subtitle?, blocks }\`); \`BlockBody\` draws
one block. Blocks are \`steps\`, \`matrix\`, \`changes\`, \`bars\`, \`list\`, \`table\`, \`stats\`, \`text\` and \`columns\`, the same
blocks as pier's \`show\` tool.

## @pier/app

\`call(method, args)\` returns a promise of the answer; \`useCall(method, args, { every })\` gives \`{ data, error, loading,
refresh }\` and asks again every \`every\` milliseconds.

| Method | Args | Answers |
| --- | --- | --- |
| \`view.read\` | \`{ thread, view }\` | The view as pi last showed it with that id in the thread, or null |
| \`thread.list\` | \`{ query?, limit? }\` | Threads, newest first: id, title, status, folder, updatedAt |
| \`thread.read\` | \`{ thread, turns? }\` | The latest turns: prompt, answer, status, error |
| \`thread.continue\` | \`{ thread, message }\` | Sends a message to a thread; \`{ queued }\` when it was working |
| \`run.list\` | \`{ workflow?, limit? }\` | Workflow runs, newest first |
| \`notify\` | \`{ message, title? }\` | Shows a macOS notification |
`

/** The page of an app: the bundle, its styles, and what a phone needs to install it. */
export function pageHtml(name: string, color: ProjectColor, version: string): string {
  const title = escapeHtml(name)
  const v = encodeURIComponent(version)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="${COLORS[color]}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${title}">
<title>${title}</title>
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icon-192.png">
<link rel="apple-touch-icon" href="icon-192.png">
<link rel="stylesheet" href="app.css?v=${v}">
</head>
<body>
<div id="root"></div>
<script type="module" src="app.js?v=${v}"></script>
</body>
</html>
`
}

/** The web app manifest that makes the app installable as a PWA; each app has its own origin, so its root is the app. */
export function webManifest(name: string, color: ProjectColor): string {
  return JSON.stringify({
    id: './',
    name,
    short_name: name,
    start_url: './',
    scope: './',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: COLORS[color],
    icons: [192, 512].map((size) => ({ src: `icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png' })),
  })
}

/** A service worker that answers from the network and falls back to the last copy, so an installed app opens offline. */
export function serviceWorker(version: string): string {
  return `const CACHE = ${JSON.stringify(`pier-app-${version}`)}
self.addEventListener('install', (event) => { self.skipWaiting() })
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))))
})
self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  event.respondWith(
    fetch(request)
      .then((response) => {
        const copy = response.clone()
        caches.open(CACHE).then((cache) => cache.put(request, copy))
        return response
      })
      .catch(() => caches.match(request).then((hit) => hit ?? Response.error())),
  )
})
`
}

/** The app's icon: its colour's square on white, as the sidebar marks projects. */
export function iconPng(color: ProjectColor, size: number): Uint8Array {
  const [r, g, b] = rgbOf(COLORS[color])
  const inset = Math.round(size * 0.22)
  const radius = Math.round(size * 0.1)
  const rows = Array.from({ length: size }, (_, y) => {
    const row = new Uint8Array(1 + size * 3)
    for (let x = 0; x < size; x += 1) {
      const inside = insideRounded(x + 0.5, y + 0.5, inset, size - inset, radius)
      row.set(inside ? [r, g, b] : [255, 255, 255], 1 + x * 3)
    }
    return row
  })
  const raw = new Uint8Array(rows.reduce((sum, row) => sum + row.length, 0))
  rows.reduce((offset, row) => {
    raw.set(row, offset)
    return offset + row.length
  }, 0)
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, size)
  view.setUint32(4, size)
  header.set([8, 2, 0, 0, 0], 8)
  return concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array()),
  ])
}

function insideRounded(x: number, y: number, from: number, to: number, radius: number): boolean {
  if (x < from || x > to || y < from || y > to) return false
  const cx = Math.min(Math.max(x, from + radius), to - radius)
  const cy = Math.min(Math.max(y, from + radius), to - radius)
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2
}

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  out.set(new TextEncoder().encode(type), 4)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  parts.reduce((offset, part) => {
    out.set(part, offset)
    return offset + part.length
  }, 0)
  return out
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) =>
  Array.from({ length: 8 }).reduce<number>((c) => (c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1), n),
)

function crc32(bytes: Uint8Array): number {
  return (
    (bytes.reduce((crc, byte) => (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0
  )
}

function rgbOf(hex: string): readonly [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

/** The project colours of the design system, which the app's icon and theme take. */
const COLORS = {
  coral: '#e5603e',
  blue: '#3c86e9',
  amber: '#e8920c',
  teal: '#0f9f94',
  violet: '#7c5cf0',
} as const satisfies Record<ProjectColor, string>
