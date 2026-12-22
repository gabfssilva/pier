import { useAtomSet } from '@effect/atom-react'
import type { AppError, AppInfo, AppsBoard } from '@pier/protocol'
import { Effect, Exit, Schedule, Stream } from 'effect'
import type { Atom } from 'effect/reactivity'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import { useCallback, useState } from 'react'
import { HostClient } from './HostClient.ts'
import { describeViewFailure } from './views.ts'

/** The apps, oldest first, and the port they run on. */
export const appsAtom = HostClient.runtime.atom(
  Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchApps', undefined)))).pipe(
    Stream.retry(Schedule.spaced('1 second')),
  ),
)

export const appCommand = {
  save: HostClient.mutation('SaveViewAsApp'),
  openInEditor: HostClient.mutation('OpenAppInEditor'),
  install: HostClient.mutation('InstallApp'),
}

/**
 * Runs an app command from a React event and keeps its failure for the screen to show beside what failed; `run`
 * answers the result, or null when it failed.
 */
export function useAppCommand<Arg, A>(
  fn: Atom.AtomResultFn<Arg, A, AppError | RpcClientError>,
): {
  readonly run: (arg: Arg) => Promise<A | null>
  readonly busy: boolean
  readonly failure: string | null
} {
  const send = useAtomSet(fn, { mode: 'promiseExit' })
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const run = useCallback(
    async (arg: Arg) => {
      setFailure(null)
      setBusy(true)
      const exit = await send(arg)
      setBusy(false)
      if (Exit.isSuccess(exit)) return exit.value
      setFailure(describeViewFailure(exit.cause))
      return null
    },
    [send],
  )
  return { run, busy, failure }
}

/**
 * Where an app runs: its own origin on the apps server, `http://<id>.localhost:<port>/`, which browsers resolve to this
 * machine, so no app shares an origin with pier or with another app.
 */
export function appUrl(board: AppsBoard, app: AppInfo): string | null {
  if (board.port === null) return null
  return `http://${app.id}.localhost:${board.port}/?v=${encodeURIComponent(app.version)}`
}

/** The Apps page open on one app. */
export function appHref(id: string): string {
  return `/apps?app=${encodeURIComponent(id)}`
}
