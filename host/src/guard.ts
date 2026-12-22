/**
 * The names a request may give as its Host and Origin: loopback, and the address the host binds when that is a
 * specific one. A page that rebinds its own DNS name to 127.0.0.1 still sends its name, so it is turned away.
 */
export function allowedNames(bind: string): ReadonlySet<string> {
  const wildcard = bind === '0.0.0.0' || bind === '::' || bind === ''
  return new Set(['127.0.0.1', 'localhost', '[::1]', ...(wildcard ? [] : [hostname(bind)])])
}

/** Whether a request with these headers comes from a page or client the host serves; a missing Origin is a non-browser client. */
export function sameSite(
  headers: { readonly host: string | undefined; readonly origin: string | undefined },
  allowed: ReadonlySet<string>,
): boolean {
  if (headers.host === undefined || !allowed.has(hostOf(`http://${headers.host}`))) return false
  return headers.origin === undefined || allowed.has(hostOf(headers.origin))
}

/** Webhooks come from other machines and carry their own secret in the path, so the Host and Origin check skips them. */
export function isWebhook(pathname: string): boolean {
  return pathname.startsWith('/hooks/')
}

function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).hostname : ''
}

function hostname(address: string): string {
  return address.includes(':') ? `[${address}]` : address
}
