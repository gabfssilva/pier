import { Option, Predicate, Schema } from 'effect'

/** Where the host listens and the token it expects. */
export type Connection = {
  readonly url: string
  readonly token: string
}

/**
 * The connection the desktop shell exposes on `globalThis.pier`, or the one baked in from
 * `EXPO_PUBLIC_PIER_URL` and `EXPO_PUBLIC_PIER_TOKEN`; `null` when neither is there.
 */
export const connection: Connection | null = Option.getOrNull(fromShell()) ?? fromEnv()

/** True inside the desktop shell, which draws the window controls itself. */
export const inDesktopShell: boolean = Option.isSome(fromShell())

/** Opens the Settings window through the desktop shell. Returns false when there is no shell to ask. */
export function openSettingsWindow(): boolean {
  const shell = bridge()
  const open: unknown = shell === null ? undefined : Reflect.get(shell, 'openSettings')
  if (!Predicate.isFunction(open)) return false
  Reflect.apply(open, shell, [])
  return true
}

/** Tells the desktop shell that the window's first page has its content, so it shows the window it kept hidden. */
export function windowReady(): void {
  const shell = bridge()
  const ready: unknown = shell === null ? undefined : Reflect.get(shell, 'ready')
  if (Predicate.isFunction(ready)) Reflect.apply(ready, shell, [])
}

/**
 * Asks for a folder: the native folder picker in the desktop shell, a path typed into a prompt elsewhere. Resolves to
 * `null` when the user cancels.
 */
export async function pickFolder(): Promise<string | null> {
  const shell = bridge()
  const pick: unknown = shell === null ? undefined : Reflect.get(shell, 'pickFolder')
  if (!Predicate.isFunction(pick)) {
    const typed = window.prompt('Folder path')
    return typed === null || typed.trim() === '' ? null : typed.trim()
  }
  const picked: unknown = await Reflect.apply(pick, shell, [])
  return Schema.decodeUnknownOption(Schema.NullOr(Schema.String))(picked).pipe(Option.getOrNull)
}

/** A URL on the host, such as an attachment's thumbnail; images can't send headers, so the token rides along. */
export function hostUrl(path: string): string {
  if (connection === null) return path
  const url = new URL(path, connection.url)
  url.searchParams.set('token', connection.token)
  return url.toString()
}

/** The WebSocket URL of the host's RPC endpoint. */
export function rpcUrl({ url, token }: Connection): string {
  const base = url.replace(/\/+$/, '').replace(/^http(s?):\/\//, (_, secure: string) => `ws${secure}://`)
  return `${base}/rpc?token=${encodeURIComponent(token)}`
}

function bridge(): object | null {
  const value: unknown = Reflect.get(globalThis, 'pier')
  return Predicate.isObject(value) ? value : null
}

function fromShell(): Option.Option<Connection> {
  const Bridge = Schema.Struct({ url: Schema.String, token: Schema.String })
  return Schema.decodeUnknownOption(Bridge)(bridge())
}

function fromEnv(): Connection | null {
  const url = process.env.EXPO_PUBLIC_PIER_URL
  const token = process.env.EXPO_PUBLIC_PIER_TOKEN
  return url && token ? { url, token } : null
}
