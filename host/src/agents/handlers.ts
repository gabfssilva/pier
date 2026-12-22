import type { ChildThread, PatchState } from '@pier/protocol'
import { AgentError, AgentsRpcs, ThreadId } from '@pier/protocol'
import { Effect, type FileSystem, Option, type Path, Ref, Stream, SubscriptionRef } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import { lookup } from '../catalog.ts'
import type { Git } from '../Git.ts'
import type { HostPaths } from '../HostPaths.ts'
import { Models } from '../Models.ts'
import type { Projects } from '../Projects.ts'
import { Threads } from '../Threads.ts'
import type { LiveThread } from '../thread/live.ts'
import { applyPatch, patchOf, stateOf } from './patch.ts'
import { childRow, childStatus } from './rows.ts'

/** Every RPC of `AgentsRpcs`. */
export const AgentsHandlers = AgentsRpcs.toLayer(
  Effect.gen(function* () {
    const threads = yield* Threads
    const models = yield* Models
    const services = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | HostPaths | Projects | Git | ChildProcessSpawner.ChildProcessSpawner
    >()
    /** Bumped when a patch is applied, so rows ask git again. */
    const applied = yield* SubscriptionRef.make(0)

    const threadOf = (id: ThreadId) => {
      const missing = new AgentError({ message: `No thread has the id ${id}.` })
      return Stream.runHead(threads.thread(id)).pipe(
        Effect.mapError(() => missing),
        Effect.flatMap((found) => (Option.isSome(found) ? Effect.succeed(found.value) : Effect.fail(missing))),
      )
    }

    /** A child that finished in a worktree of its own has a patch; git is asked once per run that ends. */
    const patchStates = (parentCwd: string) =>
      Effect.map(
        Ref.make(new Map<string, PatchState>()),
        (cache) => (thread: LiveThread, ended: number | null) =>
          Effect.gen(function* () {
            if (thread.cwd === parentCwd || ended === null || childStatus(thread) !== 'done') return 'none'
            const key = `${thread.id}:${ended}:${yield* SubscriptionRef.get(applied)}`
            const known = (yield* Ref.get(cache)).get(key)
            if (known !== undefined) return known
            const state = yield* patchOf(thread.cwd, parentCwd).pipe(
              Effect.flatMap((patch) => stateOf(patch, parentCwd)),
              Effect.orElseSucceed((): PatchState => 'none'),
            )
            yield* Ref.update(cache, (map) => new Map([...map, [key, state]]))
            return state
          }).pipe(Effect.provide(services)),
      )

    const watchChildren = (parent: ThreadId) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const parentCwd = (yield* threadOf(parent)).cwd
          const patchState = yield* patchStates(parentCwd)
          return Stream.zipLatestAll(
            threads.children(parent, false),
            models.catalog,
            SubscriptionRef.changes(applied),
          ).pipe(
            Stream.mapEffect(([family, catalog]) =>
              Effect.forEach(family, ({ id, thread }) => {
                const row = childRow(id, thread, (ref) => lookup(catalog, ref)?.info.name ?? ref.id)
                return Effect.map(patchState(thread, row.endedAt), (patch): ChildThread => ({ ...row, patch }))
              }),
            ),
            Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
          )
        }).pipe(Effect.orElseSucceed(() => Stream.succeed([]))),
      )

    const applyChildPatch = Effect.fn('ApplyChildPatch')(function* (id: ThreadId) {
      const child = yield* threadOf(id)
      if (child.agent === null) return yield* new AgentError({ message: 'This thread is not a child thread.' })
      const parent = yield* threadOf(ThreadId.make(child.agent.parent))
      const patch = yield* patchOf(child.cwd, parent.cwd).pipe(Effect.provide(services))
      yield* applyPatch(patch, parent.cwd).pipe(Effect.provide(services))
      yield* SubscriptionRef.update(applied, (count) => count + 1)
    })

    return AgentsRpcs.of({
      WatchChildren: ({ threadId }) => watchChildren(threadId),
      ApplyChildPatch: ({ threadId }) => applyChildPatch(threadId),
    })
  }),
)
