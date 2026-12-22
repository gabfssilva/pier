import { contextBridge, type IpcRendererEvent, ipcRenderer } from 'electron'

// Gives the app the host's address and token, and lets it open the Settings window, the folder picker, windows on
// remote machines and native notifications. The app reads `window.pier`.

const connection: unknown = ipcRenderer.sendSync('pier:connection')
const url = typeof connection === 'object' && connection !== null && 'url' in connection ? connection.url : null
const token = typeof connection === 'object' && connection !== null && 'token' in connection ? connection.token : null

contextBridge.exposeInMainWorld('pier', {
  url,
  token,
  openSettings: (path?: unknown) => ipcRenderer.send('pier:open-settings', typeof path === 'string' ? path : null),
  pickFolder: (): Promise<unknown> => ipcRenderer.invoke('pier:pick-folder'),
  openRemote: (remote: { readonly url: string; readonly token: string }) =>
    ipcRenderer.send('pier:open-remote', remote),
  notify: (notice: unknown) => ipcRenderer.send('pier:notify', notice),
  // The window's first page has its content: the shell shows the window, which it keeps hidden until then.
  ready: () => ipcRenderer.send('pier:ready'),
  // Preview: a DevTools command for a built-in browser tab, by its <webview>'s web contents id.
  cdp: (id: unknown, method: unknown, params: unknown): Promise<unknown> =>
    ipcRenderer.invoke('pier:cdp', id, method, params),
  onNotification: (listener: (reply: unknown) => void) => {
    const forward = (_event: IpcRendererEvent, reply: unknown) => listener(reply)
    ipcRenderer.on('pier:notification', forward)
    return () => ipcRenderer.off('pier:notification', forward)
  },
})

// The app marks draggable regions (sidebar top, panel headers) with data-pier-drag; controls inside stay clickable.
window.addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style')
  style.textContent =
    '[data-pier-drag]{-webkit-app-region:drag}' +
    '[data-pier-drag] :is(button,a,input,textarea,select,[role="button"],[role="link"],[tabindex]){-webkit-app-region:no-drag}'
  document.head.append(style)
  ipcRenderer.send('pier:resized')
})
// A page zoom changes the viewport's CSS size, so it arrives as a resize; the window buttons follow it.
window.addEventListener('resize', () => ipcRenderer.send('pier:resized'))
