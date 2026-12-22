// The app API: what an app's page may ask pier, each method behind the scope of the same name in its `app.json`.
import type { AppCall, AppScope, AppThreadLine, AppThreadRead, Turn, View } from '@pier/protocol'
import { AppError, RunStatus, SHOW_TOOL, ThreadId } from '@pier/protocol'
import { Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { run } from '../command.ts'
import { HostPaths } from '../HostPaths.ts'
import { Sessions } from '../Sessions.ts'
import { mergeThreads } from '../sidebar.ts'
import { Threads } from '../Threads.ts'
import { statusOf, titleOf } from '../thread/live.ts'

/** Answers one call of an app that holds `scopes`. */
export type AppApi = (call: AppCall, scopes: readonly AppScope[]) => Effect.Effect<unknown, AppError>

export const makeAppApi = Effect.gen(function* () {
  const threads = yield* Threads
  const sessions = yield* Sessions
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const runsFile = path.join((yield* HostPaths).home, 'workflows.json')

  const liveThread = (id: string) =>
    threads.thread(ThreadId.make(id)).pipe(
      Stream.runHead,
      Effect.flatMap(Option.match({ onNone: () => missing(id), onSome: Effect.succeed })),
      Effect.catchTag('ThreadNotFound', () => missing(id)),
    )

  const viewRead = (thread: string, key: string) =>
    Effect.map(liveThread(thread), (live) => latestView(live.turns, key))

  const threadList = (query: string | undefined, limit: number | undefined) =>
    Effect.gen(function* () {
      const index = Option.getOrElse(yield* Stream.runHead(sessions.index), () => new Map())
      const live = Option.getOrElse(yield* Stream.runHead(threads.live), () => new Map())
      const needle = query?.trim().toLowerCase() ?? ''
      return mergeThreads(index, live)
        .filter((thread) => needle === '' || thread.title.toLowerCase().includes(needle))
        .toSorted((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, limit ?? 20)
        .map(
          (thread): AppThreadLine => ({
            id: thread.id,
            title: thread.title,
            status: thread.status,
            folder: thread.cwd,
            updatedAt: thread.updatedAt,
          }),
        )
    })

  const threadRead = (thread: string, turns: number | undefined) =>
    Effect.map(
      liveThread(thread),
      (live): AppThreadRead => ({
        title: titleOf(live.name, live.turns),
        running: statusOf(live) === 'working',
        turns: live.turns
          .slice(-(turns ?? 10))
          .map((turn) => ({ prompt: turn.prompt, answer: turn.answer, status: turn.status, error: turn.error })),
      }),
    )

  const threadContinue = (thread: string, message: string) =>
    Effect.gen(function* () {
      const live = yield* liveThread(thread)
      yield* threads
        .send(live.id, message, [], live.running ? 'followUp' : 'prompt')
        .pipe(
          Effect.mapError(
            (error) =>
              new AppError({ message: error._tag === 'PiError' ? error.message : `There is no thread ${thread}.` }),
          ),
        )
      return { queued: live.running }
    })

  const runList = (workflow: string | undefined, limit: number | undefined) =>
    Effect.gen(function* () {
      const text = yield* fs.readFileString(runsFile).pipe(Effect.option)
      const runs = Option.match(Option.flatMap(text, decodeRuns), { onNone: () => [], onSome: (data) => data.runs })
      return runs.filter((line) => workflow === undefined || line.workflow === workflow).slice(0, limit ?? 20)
    })

  const notify = (message: string, title: string | undefined) =>
    Effect.gen(function* () {
      const output = yield* run('osascript', [
        '-e',
        'on run argv',
        '-e',
        'display notification (item 1 of argv) with title (item 2 of argv)',
        '-e',
        'end run',
        message,
        title ?? 'pier',
      ]).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.mapError((error) => new AppError({ message: error.message })),
      )
      if (output.code !== 0) {
        return yield* new AppError({ message: output.stderr.trim() || 'macOS did not show the notification.' })
      }
      return null
    })

  const api: AppApi = (call, scopes) => {
    if (!scopes.includes(call.method)) {
      return Effect.fail(
        new AppError({ message: `This app may not call ${call.method}: add it to the scopes in app.json.` }),
      )
    }
    switch (call.method) {
      case 'view.read':
        return viewRead(call.args.thread, call.args.view)
      case 'thread.list':
        return threadList(call.args.query, call.args.limit)
      case 'thread.read':
        return threadRead(call.args.thread, call.args.turns)
      case 'thread.continue':
        return threadContinue(call.args.thread, call.args.message)
      case 'run.list':
        return runList(call.args.workflow, call.args.limit)
      case 'notify':
        return notify(call.args.message, call.args.title)
    }
  }
  return api
})

/** What pi last showed with this key in the thread: a view's own id, or else the id of the call that showed it. */
export function latestView(turns: readonly Turn[], key: string): View | null {
  const shown = turns.flatMap((turn) =>
    turn.steps.flatMap((step) =>
      step._tag === 'Tool' &&
      step.name === SHOW_TOOL &&
      step.status !== 'failed' &&
      step.view !== null &&
      (step.view.id ?? step.id) === key
        ? [step.view]
        : [],
    ),
  )
  return shown.at(-1) ?? null
}

function missing(id: string) {
  return Effect.fail(new AppError({ message: `There is no thread ${id}.` }))
}

const decodeRuns = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      runs: Schema.Array(
        Schema.Struct({
          workflow: Schema.String,
          number: Schema.Number,
          status: RunStatus,
          startedAt: Schema.Number,
          endedAt: Schema.NullOr(Schema.Number),
          summary: Schema.NullOr(Schema.String),
          error: Schema.NullOr(Schema.String),
        }),
      ),
    }),
  ),
)
