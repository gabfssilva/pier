// How the apps server tells which app a request is for, and what it lets the page do. Every app has an origin of its
// own, so one app's page can neither read another's nor call the app API with another's scopes.
import { isAppId } from './files.ts'

/** Where Install on phone serves apps: the Mac's name in the tailnet and the HTTPS port of each app there. */
export type Tailnet = { readonly dnsName: string; readonly ports: Readonly<Record<string, number>> }

/** A request for an app: its id, the file asked for, and the origin its page has, which the app API requires. */
export type Route = { readonly id: string; readonly file: string; readonly origin: string }

/** The path tailscale serves an app from: `https://<mac>:<port>/x` reaches `/t/<id>/x` here. */
export const TAILNET_PREFIX = '/t/'

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * The app a request is for. On this Mac each app is `http://<id>.localhost:<port>`, which browsers resolve to loopback;
 * through tailscale it is a port of its own on the Mac's tailnet name. Any other Host is turned away, so a page that
 * rebinds its DNS name to 127.0.0.1 reaches nothing.
 */
export function routeOf(host: string, pathname: string, tailnet: Tailnet | null): Route | null {
  const local = /^([a-z0-9-]+)\.localhost(?::\d+)?$/.exec(host)
  if (local !== null) {
    const id = local[1] ?? ''
    return isAppId(id) ? { id, file: pathname, origin: `http://${host}` } : null
  }
  const hostname = host.replace(/:\d+$/, '')
  if (tailnet === null || !(LOOPBACK.has(hostname) || hostname === tailnet.dnsName)) return null
  if (!pathname.startsWith(TAILNET_PREFIX)) return null
  const rest = pathname.slice(TAILNET_PREFIX.length)
  const slash = rest.indexOf('/')
  const id = slash === -1 ? rest : rest.slice(0, slash)
  const port = tailnet.ports[id]
  if (!isAppId(id) || port === undefined) return null
  return { id, file: slash === -1 ? '/' : rest.slice(slash), origin: `https://${tailnet.dnsName}:${port}` }
}

/** The address of an app on this Mac. */
export function localUrl(id: string, port: number): string {
  return `http://${id}.localhost:${port}/`
}

/**
 * What an app's page may load and reach: its own files and its own server, nothing else. pier frames it from loopback
 * on any port, since the app is served by the desktop shell and by a development server alike.
 */
export const PAGE_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  'frame-ancestors http://127.0.0.1:* http://localhost:*',
].join('; ')

/** Headers every answer of the apps server carries. */
export const COMMON_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-cache',
} as const
