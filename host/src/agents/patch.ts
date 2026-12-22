import type { PatchState } from '@pier/protocol'
import { AgentError } from '@pier/protocol'
import { Effect, FileSystem, Path } from 'effect'
import { run } from '../command.ts'

// A child in a worktree of its own leaves its work there. Its patch is everything its worktree holds, untracked files
// included, against the commit it shares with the parent's checkout; a scratch index reads it without touching the
// child's own index.

/** The patch of a child in a worktree: what its work tree holds beyond the commit it shares with the parent. */
export const patchOf = Effect.fnUntraced(function* (childCwd: string, parentCwd: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const child = yield* git(childCwd, ['rev-parse', '--show-toplevel'])
  const parentHead = yield* git(parentCwd, ['rev-parse', 'HEAD'])
  const base = yield* git(child, ['merge-base', 'HEAD', parentHead])
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const scratch = yield* fs
        .makeTempDirectoryScoped({ prefix: 'pier-patch-' })
        .pipe(Effect.mapError((cause) => new AgentError({ message: cause.message })))
      const env = { GIT_INDEX_FILE: path.join(scratch, 'index') }
      yield* git(child, ['read-tree', 'HEAD'], env)
      yield* git(child, ['add', '-A'], env)
      const tree = yield* git(child, ['write-tree'], env)
      return yield* git(child, ['diff', '--binary', base, tree], {}, false)
    }),
  )
})

/** Whether the parent's checkout has the patch: `applied` when reversing it would work there. */
export const stateOf = Effect.fnUntraced(function* (patch: string, parentCwd: string) {
  if (patch === '') return 'none' satisfies PatchState
  const root = yield* git(parentCwd, ['rev-parse', '--show-toplevel'])
  const reverse = yield* run('git', ['-C', root, 'apply', '--check', '--reverse'], { stdin: patch }).pipe(
    Effect.mapError((cause) => new AgentError({ message: cause.message })),
  )
  return reverse.code === 0 ? ('applied' satisfies PatchState) : ('ready' satisfies PatchState)
})

/** Applies the patch to the parent's work tree, or fails with what git said. */
export const applyPatch = Effect.fnUntraced(function* (patch: string, parentCwd: string) {
  if (patch === '') return yield* new AgentError({ message: 'The child thread changed nothing.' })
  const root = yield* git(parentCwd, ['rev-parse', '--show-toplevel'])
  const applied = yield* run('git', ['-C', root, 'apply', '--whitespace=nowarn'], { stdin: patch }).pipe(
    Effect.mapError((cause) => new AgentError({ message: cause.message })),
  )
  if (applied.code !== 0) {
    return yield* new AgentError({ message: `The patch does not apply: ${applied.stderr.trim()}` })
  }
})

function git(cwd: string, args: readonly string[], env: Readonly<Record<string, string>> = {}, trim = true) {
  return run('git', ['-C', cwd, ...args], { env }).pipe(
    Effect.mapError((cause) => new AgentError({ message: cause.message })),
    Effect.flatMap((output) =>
      output.code === 0
        ? Effect.succeed(trim ? output.stdout.trim() : output.stdout)
        : Effect.fail(new AgentError({ message: output.stderr.trim() || `git ${args[0] ?? ''} failed` })),
    ),
  )
}
