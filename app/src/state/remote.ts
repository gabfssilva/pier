import type { RemoteState, RemoteStep } from '@pier/protocol'
import { Effect, Schedule, Stream } from 'effect'
import { HostClient } from './HostClient.ts'

/** The remotes and the SSH hosts that could be added, kept current by the host; reconnects when the host comes back. */
export const remotesAtom = HostClient.runtime.atom(
  Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchRemotes', undefined)))).pipe(
    Stream.retry(Schedule.spaced('1 second')),
  ),
)

export const remoteCommand = {
  add: HostClient.mutation('AddRemote'),
  remove: HostClient.mutation('RemoveRemote'),
} as const

const WORKING: Record<RemoteStep, string> = {
  connect: 'Connecting',
  pi: 'Installing pi',
  pier: 'Installing pier',
  start: 'Starting its host',
  tunnel: 'Opening the tunnel',
}

/** What a remote's row says about it. */
export function describeRemote(state: RemoteState): string {
  switch (state._tag) {
    case 'Connecting':
      return `${WORKING[state.step]}…`
    case 'Connected':
      return `pier ${state.version}`
    case 'Failed':
      return state.message
  }
}
