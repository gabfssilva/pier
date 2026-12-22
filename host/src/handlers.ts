import type { Folder, ThreadShelf, ThreadView } from '@pier/protocol'
import { CoreRpcs, diffViews, GitError, ThreadId } from '@pier/protocol'
import { Clock, Effect, FileSystem, Option, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { topCall } from './agents/rows.ts'
import type { Catalog } from './catalog.ts'
import { lookup, loopbackAddress } from './catalog.ts'
import { run } from './command.ts'
import type { Layout } from './Git.ts'
import { Git } from './Git.ts'
import { buildHistory, totalsOf } from './history.ts'
import { Models } from './Models.ts'
import { Projects } from './Projects.ts'
import type { SessionIndex } from './Sessions.ts'
import { Sessions } from './Sessions.ts'
import { PierState } from './State.ts'
import type { ThreadRecord } from './sidebar.ts'
import { buildShelf, buildSidebar, colorOf, mergeThreads, nameOf, ordered, projectOf, summaryOf } from './sidebar.ts'
import { Threads } from './Threads.ts'
import type { ViewContext } from './thread/live.ts'
import { contextPercent, stableView, statusOf, viewOf } from './thread/live.ts'

/** Every RPC of `CoreRpcs`, composed from the host's services. */
export const Handlers = CoreRpcs.toLayer(
  Effect.gen(function* () {
    const sessions = yield* Sessions
    const threads = yield* Threads
    const models = yield* Models
    const state = yield* PierState
    const projects = yield* Projects
    const git = yield* Git
    const fs = yield* FileSystem.FileSystem
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    // The full name of the macOS user, as `id -F` prints it.
    const account = yield* run('id', ['-F']).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.map((output) => output.stdout.trim()),
      Effect.orElseSucceed(() => ''),
    )

    /** The layout of each folder that exists; null for a folder outside git. */
    const layoutsOf = (folders: Iterable<string>) =>
      Effect.forEach(
        new Set(folders),
        (folder) =>
          Effect.gen(function* () {
            if (!(yield* fs.exists(folder).pipe(Effect.orElseSucceed(() => false)))) return []
            return [[folder, yield* git.layout(folder)] as const]
          }),
        { concurrency: 16 },
      ).pipe(Effect.map((entries) => new Map<string, Layout | null>(entries.flat())))

    /** Every thread, with projects registered for threads in folders pier has not seen, oldest first. */
    const threadsAndState = (index: SessionIndex, live: Parameters<typeof mergeThreads>[1]) =>
      Effect.gen(function* () {
        const records = mergeThreads(index, live)
        const before = yield* state.get
        const layouts = yield* layoutsOf([...records.map((record) => record.cwd), ...before.projects])
        const unseen = records
          .filter((record) => layouts.has(record.cwd))
          .toSorted((a, b) => a.createdAt - b.createdAt)
          .map((record) => projectOf(record.cwd, layouts.get(record.cwd) ?? null))
          .filter((project) => !before.projects.includes(project))
        if (unseen.length > 0) yield* state.addProjects(unseen).pipe(Effect.ignore)
        const current = unseen.length > 0 ? yield* state.get : before
        const projectLayouts = yield* layoutsOf(current.projects.filter((project) => !layouts.has(project)))
        return { records, state: current, layouts: new Map([...layouts, ...projectLayouts]) }
      })

    const everything = Stream.zipLatestAll(sessions.index, threads.live, state.changes, Stream.tick('15 seconds')).pipe(
      Stream.debounce('50 millis'),
    )

    const sameJson = <A>(a: A, b: A) => JSON.stringify(a) === JSON.stringify(b)

    const catalogLookup =
      (catalog: Catalog): ViewContext['catalog'] =>
      (ref) => {
        const entry = lookup(catalog, ref)
        return entry === null
          ? null
          : {
              name: entry.info.name,
              levels: entry.levels,
              contextWindow: entry.info.contextWindow,
              virtual: entry.info.virtual,
            }
      }

    const watchThread = (id: ThreadId) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const thread = threads.thread(id)
          const first = yield* Stream.runHead(thread)
          const cwd = Option.match(first, { onNone: () => '', onSome: (value) => value.cwd })
          // The folder is looked at again every few seconds: its branch, and its trust, which decides codemode's default.
          const places = Stream.tick('5 seconds').pipe(
            Stream.mapEffect(() =>
              Effect.gen(function* () {
                const trust = yield* projects.trustOf(cwd)
                return {
                  layout: yield* git.layout(cwd),
                  trust,
                  codemodeDefault: yield* models.codemodeDefault(cwd, trust === 'trusted'),
                }
              }),
            ),
            Stream.changesWith(sameJson),
          )
          return Stream.zipLatestAll(thread, state.changes, sessions.index, models.catalog, places).pipe(
            Stream.mapEffect(([current, pier, index, catalog, { layout, trust, codemodeDefault }]) =>
              Effect.map(Clock.currentTimeMillis, (now) => {
                const project = projectOf(cwd, layout)
                const parentPath = index.get(id)?.parentPath ?? null
                // A child pi has not written yet knows its parent only from its link.
                const parent =
                  parentPath === null
                    ? current.agent === null
                      ? undefined
                      : index.get(ThreadId.make(current.agent.parent))
                    : [...index.values()].find((info) => info.path === parentPath)
                const snoozedUntil = pier.snoozed[id] ?? null
                return viewOf(current, {
                  project,
                  projectName: nameOf(project),
                  color: colorOf(pier.projects, project),
                  branch: layout?.branch ?? null,
                  worktree: layout?.worktree ?? false,
                  parent:
                    parent === undefined
                      ? null
                      : {
                          id: parent.id,
                          title: parent.title,
                          kind: current.agent?.parent === parent.id ? 'child' : 'fork',
                        },
                  pinned: pier.pinned.includes(id),
                  snoozedUntil: snoozedUntil !== null && snoozedUntil > now ? snoozedUntil : null,
                  settled: pier.settled[id] !== undefined,
                  trust,
                  codemodeDefault,
                  catalog: catalogLookup(catalog),
                })
              }),
            ),
            // Coalesce streaming updates: diff the latest view of each 50 ms window against the last one sent.
            Stream.groupedWithin(256, '50 millis'),
            Stream.flatMap((views) => {
              const latest = views.at(-1)
              return latest === undefined ? Stream.empty : Stream.succeed(latest)
            }),
            Stream.mapAccum(
              (): ThreadView | null => null,
              (previous, next) => {
                const view = stableView(previous, next)
                return [view, diffViews(previous, view)] as const
              },
            ),
          )
        }),
      )

    const watchChanges = (id: ThreadId) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const thread = threads.thread(id)
          const first = yield* Stream.runHead(thread)
          const cwd = Option.match(first, { onNone: () => '', onSome: (value) => value.cwd })
          const layout = yield* git.layout(cwd)
          const scope = thread.pipe(
            Stream.map((current) => ({ touched: current.touched, running: current.running })),
            Stream.changesWith((a, b) => a.running === b.running && a.touched.size === b.touched.size),
          )
          const edits =
            layout === null
              ? Stream.empty
              : fs.watch(layout.root, { recursive: true }).pipe(
                  Stream.debounce('300 millis'),
                  Stream.catchCause(() => Stream.empty),
                )
          return Stream.zipLatestAll(scope, Stream.merge(Stream.make(undefined), edits)).pipe(
            Stream.mapEffect(([current]) =>
              git
                .changes(cwd, layout?.worktree === true ? null : current.touched)
                .pipe(Effect.orElseSucceed(() => ({ files: [], canOpenPr: false }))),
            ),
            Stream.changesWith(sameJson),
          )
        }),
      )

    // The totals add every child thread below this one; the rail lists the thread's own children.
    const watchHistory = (id: ThreadId) =>
      Stream.zipLatestAll(threads.thread(id), sessions.index, models.catalog, threads.children(id, true)).pipe(
        Stream.map(([current, index, catalog, family]) => {
          const file = index.get(id)?.path ?? null
          const forks = [...index.values()]
            .filter((info) => file !== null && info.parentPath === file && info.agent?.parent !== id)
            .map((info) => ({
              threadId: info.id,
              title: info.title,
              createdAt: info.createdAt,
              promptIds: info.promptIds,
            }))
          const children = family.flatMap(({ id: childId, thread }) =>
            thread.agent?.parent === id
              ? [
                  {
                    threadId: childId,
                    title: thread.agent.name,
                    status: statusOf(thread),
                    call: thread.agent.call === null ? null : topCall(thread.agent.call),
                    createdAt: thread.turns[0]?.startedAt ?? Number.MAX_SAFE_INTEGER,
                  },
                ]
              : [],
          )
          const model = (key: string) => {
            const entry = catalog.get(key)
            return {
              name: entry?.info.name ?? key,
              local: entry !== undefined && loopbackAddress(entry.baseUrl) !== null,
            }
          }
          const totals = totalsOf(
            current,
            contextPercent(current, catalogLookup(catalog)),
            family.map(({ thread }) => thread),
            model,
          )
          return buildHistory(current.turns, forks, children, totals)
        }),
        Stream.changesWith(sameJson),
      )

    const watchShelf = (shelf: ThreadShelf) =>
      everything.pipe(
        Stream.mapEffect(([index, live]) =>
          Effect.gen(function* () {
            const input = yield* threadsAndState(index, live)
            return buildShelf(shelf, {
              threads: input.records,
              state: input.state,
              layouts: input.layouts,
              now: yield* Clock.currentTimeMillis,
            })
          }),
        ),
        Stream.changesWith(sameJson),
      )

    const getFolder = Effect.fn('GetFolder')(function* (folder: string) {
      const real = yield* fs
        .realPath(folder)
        .pipe(Effect.mapError(() => new GitError({ message: `${folder} does not exist` })))
      const layout = yield* git.layout(real)
      const index = yield* Stream.runHead(sessions.index)
      const live = yield* Stream.runHead(threads.live)
      const current = yield* state.get
      const records = mergeThreads(
        Option.getOrElse(index, () => new Map()),
        Option.getOrElse(live, () => new Map()),
      )
      const layouts = yield* layoutsOf(records.map((record) => record.cwd))
      const mine = records.filter(
        (record: ThreadRecord) => projectOf(record.cwd, layouts.get(record.cwd) ?? null) === real,
      )
      return {
        path: real,
        name: nameOf(real),
        color: colorOf(current.projects, real),
        isGit: layout !== null,
        branch: layout?.branch ?? null,
        branches: layout === null ? [] : yield* git.branches(real),
        trust: yield* projects.trustOf(real),
        recent: ordered(mine)
          .slice(0, 5)
          .map((record) => summaryOf(record, current, layouts)),
      } satisfies Folder
    })

    const cwdOf = (id: ThreadId) =>
      Stream.runHead(threads.thread(id)).pipe(
        Effect.map(Option.match({ onNone: () => '', onSome: (thread) => thread.cwd })),
      )

    /** The changes Commit and Changes act on: the thread's own files, or everything in its worktree. */
    const scopeOf = Effect.fnUntraced(function* (id: ThreadId) {
      const first = yield* Stream.runHead(threads.thread(id))
      if (Option.isNone(first)) return { cwd: '', only: null }
      const layout = yield* git.layout(first.value.cwd)
      return { cwd: first.value.cwd, only: layout?.worktree === true ? null : first.value.touched }
    })

    return CoreRpcs.of({
      WatchSidebar: () =>
        everything.pipe(
          Stream.mapEffect(([index, live]) =>
            Effect.gen(function* () {
              const input = yield* threadsAndState(index, live)
              return buildSidebar({
                threads: input.records,
                state: input.state,
                layouts: input.layouts,
                account,
                now: yield* Clock.currentTimeMillis,
              })
            }),
          ),
          Stream.changesWith(sameJson),
        ),
      WatchShelf: ({ shelf }) => watchShelf(shelf),
      WatchThread: ({ threadId }) => watchThread(threadId),
      StartThread: ({ thread }) => threads.start(thread, 'otherwise'),
      Send: ({ threadId, text, attachments, delivery }) => threads.send(threadId, text, attachments, delivery),
      Stop: ({ threadId }) => threads.stop(threadId),
      Retry: ({ threadId, model }) => threads.retry(threadId, model),
      OpenInTerminal: ({ threadId }) => threads.openInTerminal(threadId),
      TakeOver: ({ threadId }) => threads.takeOver(threadId),
      AnswerAsk: ({ threadId, askId, answer }) => threads.answer(threadId, askId, answer),
      PromoteQueued: ({ threadId, index }) => threads.promote(threadId, index),
      RemoveQueued: ({ threadId, kind, index }) => threads.remove(threadId, kind, index),
      SetModel: ({ threadId, model, level }) => threads.setModel(threadId, model, level),
      SetPermission: ({ threadId, mode }) => threads.setPermission(threadId, mode),
      SetCodemode: ({ threadId, setting }) => threads.setCodemode(threadId, setting),
      Rename: ({ threadId, title }) => threads.rename(threadId, title),
      Fork: ({ threadId, entryId }) => threads.fork(threadId, entryId),
      SetPinned: ({ threadId, pinned }) => state.setPinned(threadId, pinned),
      Snooze: ({ threadId, until }) => state.snooze(threadId, until),
      Settle: ({ threadId, settled }) =>
        Effect.flatMap(Clock.currentTimeMillis, (now) => state.settle(threadId, settled ? now : null)),
      RestoreCheckpoint: ({ threadId, checkpointId }) => threads.restore(threadId, checkpointId),
      WatchChanges: ({ threadId }) => watchChanges(threadId),
      GetDiff: ({ threadId, path: file }) => Effect.flatMap(cwdOf(threadId), (cwd) => git.diff(cwd, file)),
      RevertFile: ({ threadId, path: file }) => Effect.flatMap(cwdOf(threadId), (cwd) => git.revert(cwd, file)),
      StageFile: ({ threadId, path: file, staged }) =>
        Effect.flatMap(cwdOf(threadId), (cwd) => git.stage(cwd, file, staged)),
      Commit: ({ threadId, message }) =>
        Effect.flatMap(scopeOf(threadId), ({ cwd, only }) => git.commit(cwd, message, only)),
      OpenPr: ({ threadId }) => Effect.flatMap(cwdOf(threadId), (cwd) => git.openPr(cwd)),
      WatchHistory: ({ threadId }) => watchHistory(threadId),
      GetFolder: ({ path: folder }) => getFolder(folder),
      AddProject: ({ path: folder }) => projects.add(folder),
      SetTrust: ({ path: folder, trusted }) =>
        projects.setTrust(folder, trusted).pipe(Effect.andThen(threads.release(folder))),
      GetComposerDefaults: ({ cwd }) =>
        Effect.flatMap(projects.trustOf(cwd), (trust) => models.composerDefaults(cwd, trust === 'trusted')),
      WatchModelSettings: () =>
        Stream.zipLatestAll(models.settings, sessions.index, threads.live).pipe(
          Stream.map(([settings, index, live]) => {
            const { route, ...rest } = settings
            if (route === null) return { ...rest, lastRoute: null }
            const records = mergeThreads(index, live)
            const thread = records.find((record) => record.id === route.sessionId)
            const parent = records.find((record) => record.id === thread?.parentId)
            const model = settings.models.find(
              (info) => info.provider === route.model.provider && info.id === route.model.id,
            )
            return {
              ...rest,
              lastRoute: {
                threadTitle: thread?.title ?? 'New thread',
                parentTitle: parent?.title ?? null,
                condition: route.condition,
                requestedLevel: route.requestedLevel,
                model: model?.name ?? route.model.id,
                level: route.level,
                at: route.at,
              },
            }
          }),
          Stream.changesWith(sameJson),
        ),
      SetDefaultModel: ({ model, level }) => models.setDefaultModel(model, level),
      SetAutoRules: ({ rules }) => models.setAutoRules(rules),
      SetModelInAuto: ({ model, inAuto }) => models.setModelInAuto(model, inAuto),
      SignIn: ({ provider }) => models.signIn(provider),
    })
  }),
)
