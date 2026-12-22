import { useAtomSet } from '@effect/atom-react'
import type { McpError, PackagesError } from '@pier/protocol'
import { Cause, Exit, Option } from 'effect'
import type { Atom } from 'effect/reactivity'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import { failureAtom } from '../../state/atoms.ts'

export type SettingsFailure = PackagesError | McpError | RpcClientError

/** What to tell the user when a Packages or MCP command, or a watched list, failed. */
export function describeSettingsFailure(cause: Cause.Cause<SettingsFailure | Cause.NoSuchElementError>): string {
  return Option.match(Cause.findErrorOption(cause), {
    onNone: () => 'Something went wrong in pier.',
    onSome: (error) => {
      switch (error._tag) {
        case 'PackagesError':
        case 'McpError':
          return error.message
        case 'RpcClientError':
          return "Can't reach the host."
        case 'NoSuchElementError':
          return 'The host stopped sending updates.'
      }
    },
  })
}

/**
 * Runs a Packages or MCP command from a React event, reporting a failure through `failureAtom` like the other
 * settings pages. Resolves to whether it succeeded, with its result.
 */
export function useSettingsCommand<Arg, A, E extends SettingsFailure>(
  fn: Atom.AtomResultFn<Arg, A, E>,
): (arg: Arg) => Promise<Option.Option<A>> {
  const run = useAtomSet(fn, { mode: 'promiseExit' })
  const setFailure = useAtomSet(failureAtom)
  return async (arg) => {
    setFailure(null)
    const exit = await run(arg)
    if (Exit.isSuccess(exit)) return Option.some(exit.value)
    setFailure(describeSettingsFailure(exit.cause))
    return Option.none()
  }
}
