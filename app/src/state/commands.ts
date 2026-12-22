import { useAtomSet } from '@effect/atom-react'
import { Exit, Option } from 'effect'
import type { Atom } from 'effect/reactivity'
import { failureAtom } from './atoms.ts'
import { describeFailure, type HostFailure } from './errors.ts'

/**
 * Runs a host command from a React event. A failure is reported through `failureAtom`, where the screen shows it; the
 * caller gets the result when there is one.
 */
export function useCommand<Arg, A, E extends HostFailure>(
  fn: Atom.AtomResultFn<Arg, A, E>,
): (arg: Arg) => Promise<Option.Option<A>> {
  const run = useAtomSet(fn, { mode: 'promiseExit' })
  const setFailure = useAtomSet(failureAtom)
  return async (arg) => {
    setFailure(null)
    const exit = await run(arg)
    if (Exit.isSuccess(exit)) return Option.some(exit.value)
    setFailure(describeFailure(exit.cause))
    return Option.none()
  }
}
