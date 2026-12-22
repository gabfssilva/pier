import { execFile, spawn } from 'node:child_process'
import { openSync } from 'node:fs'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

// The window's side of the host's lifetime: the host runs detached and outlives every window, so the shell finds it
// through `host.json`, starts one when none answers, and notices when another one takes its place.

export type Connection = { readonly url: string; readonly token: string }
export type Announcement = Connection & { readonly pid: number; readonly version: string | null }

/** pier's folder: `PIER_HOME`, or `~/.pier`. */
export const pierHome = process.env.PIER_HOME ?? join(homedir(), '.pier')

/**
 * Reuses the host `host.json` announces when it answers, or starts one: the packaged app runs the pi package's launcher
 * that `/pier` recorded in `install.json`; a development shell runs the repo's source.
 */
export async function ensureHost(shell: { readonly packaged: boolean; readonly repo: string }): Promise<Announcement> {
  const running = await announced()
  if (running !== null && (await healthy(running.url))) {
    if (shell.packaged || !(await sourceChanged(shell.repo))) return running
    // A development host runs the source it started from, which the app no longer matches. It stops as soon as no
    // thread is working; until then the window keeps using it, and `watchHost` starts the new one once it is gone.
    await stopHost(running, 'idle')
    if (!(await stops(running.url))) return running
  }
  return shell.packaged ? await launch() : await startFromRepo(shell.repo)
}

/** Whether the repo's host source changed after the running host announced itself in `host.json`. */
async function sourceChanged(repo: string): Promise<boolean> {
  const started = await stat(join(pierHome, 'host.json')).then(
    (info) => info.mtimeMs,
    () => 0,
  )
  const dirs = ['host/src', 'host/extension', 'packages/protocol/src'].map((dir) => join(repo, dir))
  const entries = (await Promise.all(dirs.map((dir) => readdir(dir, { recursive: true, withFileTypes: true })))).flat()
  const files = entries.filter((entry) => entry.isFile() && !entry.name.endsWith('.test.ts'))
  const changed = await Promise.all(
    files.map((entry) => stat(join(entry.parentPath, entry.name)).then((info) => info.mtimeMs > started)),
  )
  return changed.includes(true)
}

/** Whether the host at `url` stops answering within three seconds. */
async function stops(url: string): Promise<boolean> {
  for (let attempt = 0; attempt < 15; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 200))
    if (!(await healthy(url))) return true
  }
  return false
}

export async function announced(): Promise<Announcement | null> {
  const value = await readJson(join(pierHome, 'host.json'))
  if (value === null) return null
  const { url, token, pid, version } = value
  return typeof url === 'string' && typeof token === 'string' && typeof pid === 'number'
    ? { url, token, pid, version: typeof version === 'string' ? version : null }
    : null
}

export async function healthy(url: string): Promise<boolean> {
  try {
    return (await fetch(new URL('/health', url), { signal: AbortSignal.timeout(2000) })).ok
  } catch {
    return false
  }
}

/** Asks the host to stop now, or once no thread is working; its pi processes end with it. */
export async function stopHost(host: Connection, when: 'now' | 'idle' = 'now'): Promise<void> {
  try {
    await fetch(new URL(`/shutdown?when=${when}`, host.url), {
      method: 'POST',
      headers: { authorization: `Bearer ${host.token}` },
      signal: AbortSignal.timeout(2000),
    })
  } catch {
    // A host that is already gone needs no stopping.
  }
}

/**
 * Checks the host every two seconds. A host that answers under a new pid replaced the old one, such as after an
 * update; a host that stopped answering is started again. Either way `onChange` gets the host to use.
 */
export function watchHost(
  shell: { readonly packaged: boolean; readonly repo: string },
  current: () => Announcement | null,
  onChange: (next: Announcement) => void,
): void {
  let busy = false
  let misses = 0
  setInterval(async () => {
    if (busy) return
    busy = true
    try {
      const host = current()
      if (host === null) return
      const next = await announced()
      if (next !== null && next.pid !== host.pid && (await healthy(next.url))) {
        misses = 0
        onChange(next)
      } else if (await healthy(host.url)) {
        misses = 0
      } else if (++misses >= 2) {
        onChange(await ensureHost(shell))
        misses = 0
      }
    } catch (error) {
      console.error('pier: could not reach the host', error)
    } finally {
      busy = false
    }
  }, 2000)
}

async function launch(): Promise<Announcement> {
  const record = await readJson(join(pierHome, 'install.json'))
  const node = record?.node
  const launcher = record?.launch
  if (typeof node !== 'string' || typeof launcher !== 'string') {
    throw new Error('pier is not set up on this Mac. Run /pier in pi to finish setting it up.')
  }
  // The launcher prints the host once it answers, and host.json says the same.
  await promisify(execFile)(node, [launcher], { timeout: 30_000 })
  const host = await announced()
  if (host === null) throw new Error(`The pier host did not start; see ${join(pierHome, 'host.log')}.`)
  return host
}

async function startFromRepo(repo: string): Promise<Announcement> {
  await mkdir(pierHome, { recursive: true })
  const log = openSync(join(pierHome, 'host.log'), 'a')
  const host = spawn(process.env.PIER_NODE ?? 'node', [join(repo, 'host', 'src', 'main.ts')], {
    cwd: repo,
    detached: true,
    stdio: ['ignore', log, log],
    env: process.env,
  })
  host.unref()
  for (let attempt = 0; attempt < 100; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 200))
    const started = await announced()
    // A stale host.json from a dead host stays until the new host overwrites it, and its url answers as soon as the
    // new host listens, so only the announcement carrying our child's pid counts.
    if (started !== null && started.pid === host.pid && (await healthy(started.url))) return started
  }
  throw new Error('The pier host did not start; run `bun run host` to see why.')
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = JSON.parse(await readFile(file, 'utf8'))
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : null
  } catch {
    return null
  }
}
