import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  Notification,
  type OpenDialogOptions,
  shell,
  type WebContents,
  webContents,
} from 'electron'
import { type Announcement, type Connection, ensureHost, stopHost, watchHost } from './host.ts'

// The Electron shell: it finds or starts the host, then opens the app's web build in macOS windows. The host outlives
// the windows, so quitting leaves threads and triggers running; Stop Host and Quit ends both. Windows on a remote
// machine load the app from that machine's host, through the SSH tunnel the local host keeps open.

const repo = join(import.meta.dirname, '..', '..')
const backdrop = '#f8f8f8'
const shellKind = { packaged: app.isPackaged, repo }

let host: Announcement | null = null
let settingsWindow: BrowserWindow | null = null
/** The connection of each window on a remote machine, by its web contents; the other windows use the local host. */
const remotes = new Map<number, Connection>()

app.setName('pier')

app.whenReady().then(async () => {
  try {
    host = await ensureHost(shellKind)
  } catch (error) {
    dialog.showErrorBox('pier could not start', error instanceof Error ? error.message : String(error))
    app.quit()
    return
  }
  ipcMain.on('pier:connection', (event) => {
    event.returnValue = remotes.get(event.sender.id) ?? (host === null ? null : { url: host.url, token: host.token })
  })
  ipcMain.on('pier:open-remote', (_event, remote: unknown) => openRemote(remote))
  ipcMain.on('pier:open-settings', (event, path: unknown) => {
    const page = typeof path === 'string' && path.startsWith('/settings/') ? path : undefined
    const remote = remotes.get(event.sender.id)
    if (remote === undefined) openSettings(page)
    else openRemote(remote, page ?? '/settings/models')
  })
  ipcMain.on('pier:resized', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (window !== null) placeWindowButtons(window)
  })
  ipcMain.handle('pier:pick-folder', async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    const options: OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
    const picked = window === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window, options)
    return picked.canceled ? null : (picked.filePaths[0] ?? null)
  })
  ipcMain.on('pier:notify', (event, notice: unknown) => notify(event.sender, notice))
  ipcMain.handle('pier:cdp', (event, id: unknown, method: unknown, params: unknown) =>
    previewCdp(event.sender, id, method, params),
  )
  Menu.setApplicationMenu(menu())
  openMain()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openMain()
  })
  watchHost(
    shellKind,
    () => host,
    (next) => void switchHost(next),
  )
})

app.on('window-all-closed', () => app.quit())

// Preview: the built-in browser is a <webview> in the app's window. Guests get no preload and no Node, live in a
// `persist:pier-preview-*` partition, and only the window that embeds a guest can send it DevTools commands.
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event, preferences, params) => {
    delete preferences.preload
    preferences.nodeIntegration = false
    preferences.contextIsolation = true
    preferences.sandbox = true
    if (params.partition?.startsWith('persist:pier-preview-') !== true) event.preventDefault()
  })
  contents.on('did-attach-webview', (_attached, guest) => {
    // A link that opens a window opens in the same tab instead.
    guest.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('http://') || url.startsWith('https://')) void guest.loadURL(url)
      return { action: 'deny' }
    })
  })
})

async function previewCdp(sender: WebContents, id: unknown, method: unknown, params: unknown): Promise<unknown> {
  if (typeof id !== 'number' || typeof method !== 'string') throw new Error('Bad DevTools command')
  const guest = webContents.fromId(id)
  if (guest === undefined || guest.hostWebContents !== sender) throw new Error('No such built-in browser tab')
  if (!guest.debugger.isAttached()) guest.debugger.attach('1.3')
  return guest.debugger.sendCommand(method, typeof params === 'object' && params !== null ? params : {})
}

/**
 * Moves the local windows to the host that took over, reloading them so they get its web build. When that host is an
 * update and the app on disk has already been replaced with its version, the app restarts on it instead.
 */
async function switchHost(next: Announcement): Promise<void> {
  host = next
  if (shellKind.packaged && next.version !== null && next.version !== app.getVersion()) {
    if ((await bundledVersion()) === next.version) {
      app.relaunch()
      app.exit(0)
      return
    }
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (remotes.has(window.webContents.id)) continue
    const current = window.webContents.getURL()
    window.loadURL(appUrl(URL.canParse(current) ? new URL(current).pathname : '/'))
  }
}

/** The version of the pier.app on disk, which an update replaces while the old one runs. */
async function bundledVersion(): Promise<string | null> {
  const bundle = dirname(dirname(dirname(app.getPath('exe'))))
  try {
    const plist = join(bundle, 'Contents', 'Info.plist')
    const { stdout } = await promisify(execFile)('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist])
    return stdout.trim()
  } catch {
    return null
  }
}

/** Opens a window on a remote machine at `path`, or focuses the one already open there. */
function openRemote(remote: unknown, path = '/'): void {
  if (typeof remote !== 'object' || remote === null) return
  const { url, token } = { url: Reflect.get(remote, 'url'), token: Reflect.get(remote, 'token') }
  if (typeof url !== 'string' || typeof token !== 'string') return
  const open = BrowserWindow.getAllWindows().find(
    (window) =>
      remotes.get(window.webContents.id)?.url === url &&
      URL.canParse(window.webContents.getURL()) &&
      new URL(window.webContents.getURL()).pathname.startsWith('/settings') === path.startsWith('/settings'),
  )
  if (open !== undefined) {
    open.focus()
    return
  }
  const size = path.startsWith('/settings')
    ? { width: 1040, height: 800, minWidth: 760, minHeight: 560 }
    : { width: 1440, height: 900, minWidth: 960, minHeight: 600 }
  const window = createWindow(size, url)
  const id = window.webContents.id
  remotes.set(id, { url, token })
  window.on('closed', () => remotes.delete(id))
  window.loadURL(new URL(path, url).toString())
}

async function stopHostAndQuit(): Promise<void> {
  if (host !== null) await stopHost(host)
  app.quit()
}

/** An Inbox item as the app asks to show it: `actions` are the buttons, after a click on the notification itself. */
type Notice = {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly actions: readonly { readonly id: string; readonly label: string }[]
}

/** Notifications on screen, kept until they close: macOS drops the clicks of one that was garbage-collected. */
const notifications = new Set<Notification>()

/**
 * Shows an Inbox item as a native notification. A click on it, or on one of its buttons, goes back to the window that
 * asked as `pier:notification` with the item and the action (`open` for a click); Open and Review changes bring the
 * window forward, the other buttons act in the background.
 */
function notify(sender: WebContents, notice: unknown): void {
  if (!isNotice(notice) || !Notification.isSupported()) return
  const shown = new Notification({
    title: notice.title,
    body: notice.body,
    actions: notice.actions.map((action) => ({ type: 'button', text: action.label })),
  })
  const reply = (action: string) => {
    if (sender.isDestroyed()) return
    const window = BrowserWindow.fromWebContents(sender)
    if (window !== null && (action === 'open' || action === 'review-changes')) {
      window.show()
      window.focus()
    }
    sender.send('pier:notification', { id: notice.id, action })
  }
  shown.on('click', () => reply('open'))
  shown.on('action', (details) => {
    const action = notice.actions[details.actionIndex]
    if (action !== undefined) reply(action.id)
  })
  shown.on('close', () => notifications.delete(shown))
  notifications.add(shown)
  shown.show()
}

function isNotice(value: unknown): value is Notice {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.body === 'string' &&
    Array.isArray(value.actions) &&
    value.actions.every(
      (action: unknown) => isRecord(action) && typeof action.id === 'string' && typeof action.label === 'string',
    )
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function openMain(): void {
  const window = createWindow({ width: 1440, height: 900, minWidth: 960, minHeight: 600 })
  window.loadURL(appUrl('/'))
}

/** Opens the Settings window, or focuses it; a `page` it isn't showing is loaded in it. */
function openSettings(page?: string): void {
  if (settingsWindow !== null && !settingsWindow.isDestroyed()) {
    if (page !== undefined && new URL(settingsWindow.webContents.getURL()).pathname !== page) {
      settingsWindow.loadURL(appUrl(page))
    }
    settingsWindow.focus()
    return
  }
  settingsWindow = createWindow({ width: 1040, height: 800, minWidth: 760, minHeight: 560 })
  settingsWindow.loadURL(appUrl(page ?? '/settings/models'))
}

/**
 * Centers the first native window button on the sidebar's top-row slot, at CSS (22px, 28px), which moves with the page
 * zoom while the buttons don't. The position is the top-left of a 14pt circle.
 */
function placeWindowButtons(window: BrowserWindow): void {
  const zoom = window.webContents.getZoomFactor()
  window.setWindowButtonPosition({ x: Math.round(22 * zoom - 7), y: Math.round(28 * zoom - 7) })
}

function createWindow(
  size: { width: number; height: number; minWidth: number; minHeight: number },
  base: string = appUrl('/'),
): BrowserWindow {
  const window = new BrowserWindow({
    ...size,
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 15, y: 21 },
    backgroundColor: backdrop,
    webPreferences: {
      preload: join(import.meta.dirname, 'preload.cjs'),
      webviewTag: true,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  // The window stays hidden until the app reports that its first page has its content, so it never opens empty; an app
  // that never reports, such as an older one on a remote machine, shows after two seconds anyway.
  const show = () => {
    clearTimeout(fallback)
    if (!window.isDestroyed() && !window.isVisible()) window.show()
  }
  const fallback = setTimeout(show, 2000)
  window.webContents.ipc.once('pier:ready', show)
  // Links in answers open in the default browser; the window only navigates inside the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== new URL(base).origin) {
      event.preventDefault()
      shell.openExternal(url)
    }
  })
  return window
}

function appUrl(path: string): string {
  const base = process.env.PIER_APP_URL ?? host?.url ?? 'http://127.0.0.1:4317'
  return new URL(path, base).toString()
}

function menu(): Menu {
  return Menu.buildFromTemplate([
    {
      label: 'pier',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => openSettings() },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
        { label: 'Stop Host and Quit', accelerator: 'Alt+CmdOrCtrl+Q', click: () => void stopHostAndQuit() },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ])
}
