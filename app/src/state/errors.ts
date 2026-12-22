import type { AgentError, GitError, PiError, SettingsError, ThreadNotFound } from '@pier/protocol'
import { Cause, Option } from 'effect'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

export type HostFailure = PiError | GitError | SettingsError | AgentError | ThreadNotFound | RpcClientError

/**
 * What to tell the user when a command to the host failed. A watched stream that ends before its first value fails with
 * `NoSuchElementError`.
 */
export function describeFailure(cause: Cause.Cause<HostFailure | Cause.NoSuchElementError>): string {
  return Option.match(Cause.findErrorOption(cause), {
    onNone: () => 'Something went wrong in pier.',
    onSome: (error) => {
      switch (error._tag) {
        case 'PiError':
        case 'GitError':
        case 'SettingsError':
        case 'AgentError':
          return error.message
        case 'ThreadNotFound':
          return 'The host no longer has this thread.'
        case 'RpcClientError':
          return "Can't reach the host."
        case 'NoSuchElementError':
          return 'The host stopped sending updates.'
      }
    },
  })
}
