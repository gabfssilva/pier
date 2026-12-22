import type {
  AskAnswer,
  Attachment,
  AutoCondition,
  CodemodeSetting,
  Delivery,
  ModelRef,
  NewThread,
  PermissionMode,
  Queue,
  QueueKind,
  ThinkingLevel,
} from '@pier/protocol'
import { GitError, PiError, ThreadId, ThreadNotFound } from '@pier/protocol'
import {
  Clock,
  Context,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  PubSub,
  Ref,
  Schedule,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
  SynchronizedRef,
} from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import type { Spawn } from './agents/link.ts'
import { AGENT_FLAG, CHILD_SLOTS } from './agents/link.ts'
import type { Slots } from './agents/slots.ts'
import { claim, force, free } from './agents/slots.ts'
import { Git } from './Git.ts'
import { HostPaths } from './HostPaths.ts'
import type { PiProcess } from './pi/PiProcess.ts'
import { spawnPi } from './pi/PiProcess.ts'
import type { TerminalLock } from './pi/pier.ts'
import {
  CHECKPOINT_REF_PREFIX,
  PERMISSION_OPTIONS,
  RESTORE_FAILED,
  RETRY_COMMAND,
  TERMINAL_LOCKS,
  TerminalLocks,
} from './pi/pier.ts'
import { NO_USAGE } from './pi/session.ts'
import type { ImageBlock, PiRecord } from './pi/wire.ts'
import { ClearedQueue, ForkMessages, isImage, isUser, PiState, SessionStats, ThinkingLevels } from './pi/wire.ts'
import { Sessions } from './Sessions.ts'
import { PierState } from './State.ts'
import type { LiveSummary } from './sidebar.ts'
import { childrenOf, mergeThreads } from './sidebar.ts'
import { openTerminal, shellQuote } from './terminal.ts'
import type { LiveThread } from './thread/live.ts'
import {
  applyRecord,
  fromHistory,
  levelOf,
  piExited,
  removeAsk,
  statusOf,
  titleOf,
  withEntryIds,
  withStats,
} from './thread/live.ts'
import { extensionOf, imageKey, withAttachedFiles } from './thread/turns.ts'
import { GUIDE_FLAG } from './workflows/guide.ts'

/** Threads being watched or worked on, each with at most one pi process. */
export class Threads extends Context.Service<
  Threads,
  {
    /** The thread as the host holds it, then every change to it. */
    thread(id: ThreadId): Stream.Stream<LiveThread, ThreadNotFound>
    /** Starts a thread; `origin` says who starts its runs, which `auto` routes by. */
    start(thread: NewThread, origin: AutoCondition): Effect.Effect<ThreadId, PiError | GitError>
    /** Starts a child thread of a running thread; it waits for a slot when its parent already runs two. */
    spawn(child: Spawn): Effect.Effect<ThreadId, ThreadNotFound | PiError | GitError>
    /**
     * The child threads `parent` started, in the order they started, then every change to them; `deep` adds their
     * children.
     */
    children(
      parent: ThreadId,
      deep: boolean,
    ): Stream.Stream<readonly { readonly id: ThreadId; readonly thread: LiveThread }[]>
    send(
      id: ThreadId,
      text: string,
      attachments: readonly Attachment[],
      delivery: Delivery,
    ): Effect.Effect<void, ThreadNotFound | PiError>
    /** Stops the run and returns the queued messages, which no longer reach pi. A child waiting for a slot is dropped. */
    stop(id: ThreadId): Effect.Effect<Queue, ThreadNotFound | PiError>
    /** Runs the latest turn again from where it ended; `model` answers this run only. */
    retry(id: ThreadId, model: ModelRef | null): Effect.Effect<void, ThreadNotFound | PiError>
    /** Ends the idle pi processes of threads in `folder`, so their next run loads what changed there. */
    release(folder: string): Effect.Effect<void>
    /** Hands the thread to pi in Terminal; the host only reads it until `takeOver`. */
    openInTerminal(id: ThreadId): Effect.Effect<void, ThreadNotFound | PiError>
    /** Takes the thread back from the terminal, whose pi then refuses new input. */
    takeOver(id: ThreadId): Effect.Effect<void, ThreadNotFound | PiError>
    answer(id: ThreadId, askId: string, answer: AskAnswer): Effect.Effect<void, ThreadNotFound>
    promote(id: ThreadId, index: number): Effect.Effect<void, ThreadNotFound | PiError>
    remove(id: ThreadId, kind: QueueKind, index: number): Effect.Effect<void, ThreadNotFound | PiError>
    setModel(id: ThreadId, model: ModelRef, level: ThinkingLevel | null): Effect.Effect<void, ThreadNotFound | PiError>
    setPermission(id: ThreadId, mode: PermissionMode): Effect.Effect<void, ThreadNotFound | PiError>
    setCodemode(id: ThreadId, setting: CodemodeSetting): Effect.Effect<void, ThreadNotFound | PiError>
    rename(id: ThreadId, title: string): Effect.Effect<void, ThreadNotFound | PiError>
    fork(id: ThreadId, entryId: string | null): Effect.Effect<ThreadId, ThreadNotFound | PiError>
    restore(id: ThreadId, checkpoint: string): Effect.Effect<void, ThreadNotFound | PiError | GitError>
    /** An image a prompt of the thread carried, by the key in its attachment URL. */
    image(
      id: ThreadId,
      key: string,
    ): Effect.Effect<Option.Option<{ readonly data: Uint8Array; readonly mimeType: string }>>
    /** Summaries of the threads the host holds, then every change to them. */
    readonly live: Stream.Stream<ReadonlyMap<ThreadId, LiveSummary>>
  }
>()('pier/Threads') {
  static readonly layer = Layer.effect(
    Threads,
    Effect.gen(function* () {
      const sessions = yield* Sessions
      const state = yield* PierState
      const git = yield* Git
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const paths = yield* HostPaths
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const layerScope = yield* Effect.scope
      const hubs = yield* SynchronizedRef.make<ReadonlyMap<ThreadId, Hub>>(new Map())
      const live = yield* SubscriptionRef.make<ReadonlyMap<ThreadId, LiveSummary>>(new Map())
      const slots = yield* SynchronizedRef.make<Slots>(new Map())
      const imagesDir = path.join(paths.home, 'attachments', 'images')
      const locksFile = path.join(paths.home, TERMINAL_LOCKS)

      const publish = Effect.fnUntraced(function* (thread: LiveThread) {
        const id = thread.id
        // A new thread is published once pi has reported its session id and the hub is registered under it.
        if (!(yield* SynchronizedRef.get(hubs)).has(id)) return
        const now = yield* Clock.currentTimeMillis
        const summary: LiveSummary = {
          status: statusOf(thread),
          title: titleOf(thread.name, thread.turns),
          cwd: thread.cwd,
          updatedAt: now,
          parentId: thread.agent === null ? null : ThreadId.make(thread.agent.parent),
        }
        yield* SubscriptionRef.update(live, (map) => {
          const previous = map.get(id)
          return previous !== undefined && previous.status === summary.status && previous.title === summary.title
            ? map
            : new Map([...map, [id, summary]])
        })
      })

      const update = Effect.fnUntraced(function* (hub: Hub, f: (thread: LiveThread) => LiveThread) {
        yield* publish(yield* SubscriptionRef.updateAndGet(hub.thread, f))
      })

      const hubFor = Effect.fnUntraced(function* (id: ThreadId) {
        return yield* SynchronizedRef.modifyEffect(hubs, (map) => {
          const existing = map.get(id)
          if (existing !== undefined) return Effect.succeed([existing, map] as const)
          return Effect.gen(function* () {
            const info = yield* sessions.find(id)
            const session = yield* sessions
              .read(info.path)
              .pipe(Effect.mapError(() => new ThreadNotFound({ threadId: id })))
            const hub = yield* makeHub(fromHistory(id, info.cwd, session), info.path)
            const lock = (yield* readLocks)[id]
            if (lock?.holder === 'terminal') {
              if (lock.pid === 0 || (yield* alive(lock.pid))) {
                yield* SubscriptionRef.update(hub.thread, (thread) => ({ ...thread, inTerminal: true }))
                yield* followTerminal(hub, id).pipe(Effect.forkIn(layerScope))
              } else {
                yield* writeLock(id, null).pipe(Effect.ignore)
              }
            }
            return [hub, new Map([...map, [id, hub]])] as const
          })
        })
      })

      const decode =
        <A>(schema: Schema.Codec<A, unknown>, command: string) =>
        (data: unknown) =>
          Schema.decodeUnknownEffect(schema)(data).pipe(
            Effect.mapError(() => new PiError({ message: `pi answered ${command} with an unexpected shape` })),
          )

      /** What pi knows after a run or a model change: the selection, its levels, the stats and the prompt entries. */
      const refresh = Effect.fnUntraced(function* (hub: Hub, pi: PiProcess) {
        const state = yield* pi.request({ type: 'get_state' }).pipe(Effect.flatMap(decode(PiState, 'get_state')))
        const levels = yield* pi
          .request({ type: 'get_available_thinking_levels' })
          .pipe(Effect.flatMap(decode(ThinkingLevels, 'get_available_thinking_levels')))
        const stats = yield* pi
          .request({ type: 'get_session_stats' })
          .pipe(Effect.flatMap(decode(SessionStats, 'get_session_stats')))
        const prompts = yield* pi
          .request({ type: 'get_fork_messages' })
          .pipe(Effect.flatMap(decode(ForkMessages, 'get_fork_messages')))
        if (state.sessionFile !== undefined) yield* Ref.set(hub.path, state.sessionFile)
        yield* update(hub, (thread) =>
          withEntryIds(
            withStats(
              {
                ...thread,
                selection:
                  state.model === undefined ? thread.selection : { provider: state.model.provider, id: state.model.id },
                level: levelOf(state.thinkingLevel ?? '') ?? thread.level,
                levels: levels.levels.flatMap((level) => Option.toArray(Option.fromNullishOr(levelOf(level)))),
              },
              {
                input: stats.tokens.input,
                output: stats.tokens.output,
                cost: stats.cost,
                contextPercent: stats.contextUsage?.percent ?? null,
              },
            ),
            prompts.messages.map((message) => message.entryId),
          ),
        )
      })

      const onRecord = (hub: Hub) => (record: PiRecord) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          yield* update(hub, (current) => applyRecord(current, record, now))
          if (record.type === 'extension_ui_request') {
            if (ASK_METHODS.includes(record.method)) yield* wake(hub)
            if (record.method === 'notify' && record.notifyType === 'error' && record.message !== undefined) {
              yield* PubSub.publish(hub.notices, record.message)
            }
            if (record.timeout !== undefined) {
              // pi resolves a timed-out dialog on its own and says nothing, so the ask is dropped here too.
              yield* Effect.sleep(record.timeout).pipe(
                Effect.andThen(update(hub, (current) => removeAsk(current, record.id))),
                Effect.forkIn(layerScope),
              )
            }
          }
          if (record.type === 'agent_settled') {
            yield* freeSlot(hub).pipe(Effect.forkIn(layerScope))
            // Requests wait for responses that this same reader delivers, so they run on their own fiber.
            const running = yield* SynchronizedRef.get(hub.process)
            if (Option.isSome(running)) {
              const pi = running.value.pi
              const model = yield* Ref.getAndSet(hub.restoreModel, null)
              const restore =
                model === null
                  ? Effect.void
                  : pi
                      .request({ type: 'set_model', provider: model.ref.provider, modelId: model.ref.id })
                      .pipe(
                        Effect.andThen(
                          model.level === null
                            ? Effect.void
                            : pi.request({ type: 'set_thinking_level', level: model.level }),
                        ),
                      )
              yield* restore.pipe(
                Effect.andThen(refresh(hub, pi)),
                Effect.catchCause((cause) => Effect.logWarning('Could not refresh a thread after its run', cause)),
                Effect.forkIn(layerScope),
              )
            }
          }
        })

      /** A child that ended gives its slot to the first child of its parent that waits for one. */
      const freeSlot = (hub: Hub): Effect.Effect<void> =>
        Effect.gen(function* () {
          const thread = yield* SubscriptionRef.get(hub.thread)
          const link = thread.agent
          if (link === null || thread.queued || thread.running) return
          const next = yield* SynchronizedRef.modify(slots, (current) =>
            free(current, link.parent, thread.id, CHILD_SLOTS),
          )
          if (next !== null) yield* startHeld(ThreadId.make(next))
        })

      /** Sends a waiting child its first prompt. */
      const startHeld = (id: ThreadId): Effect.Effect<void> =>
        Effect.gen(function* () {
          const hub = (yield* SynchronizedRef.get(hubs)).get(id)
          if (hub === undefined) return
          const prompt = yield* Ref.getAndSet(hub.held, null)
          if (prompt === null) return
          yield* update(hub, (thread) => ({ ...thread, queued: false }))
          const pi = yield* processFor(hub)
          yield* pi.request({ type: 'prompt', message: prompt })
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning('Could not start a child thread that waited for a slot', cause),
          ),
        )

      /** A snoozed thread comes back when pi asks for something. */
      const wake = Effect.fnUntraced(function* (hub: Hub) {
        const id = (yield* SubscriptionRef.get(hub.thread)).id
        if ((yield* state.get).snoozed[id] === undefined) return
        yield* state.snooze(id, null).pipe(Effect.catch((error) => Effect.logWarning(error.message)))
      })

      const readLocks = fs
        .readFileString(locksFile)
        .pipe(
          Effect.option,
          Effect.map(Option.flatMap(decodeLocks)),
          Effect.map(Option.getOrElse((): TerminalLocks => ({}))),
        )

      const writeLock = (id: ThreadId, lock: TerminalLock | null) =>
        Effect.gen(function* () {
          const others = Object.entries(yield* readLocks).filter(([key]) => key !== id)
          const next = Object.fromEntries(lock === null ? others : [...others, [id, lock] as const])
          yield* fs.makeDirectory(paths.home, { recursive: true })
          yield* fs.writeFileString(`${locksFile}.pier-tmp`, JSON.stringify(next))
          yield* fs.rename(`${locksFile}.pier-tmp`, locksFile)
        }).pipe(Effect.mapError((cause) => new PiError({ message: `Could not write ${locksFile}: ${cause.message}` })))

      /** Reads the thread again from its session file, which pi in the terminal writes. */
      const reload = Effect.fnUntraced(function* (hub: Hub) {
        const file = yield* Ref.get(hub.path)
        if (file === null) return
        const session = yield* sessions.read(file)
        yield* update(hub, (thread) => ({
          ...fromHistory(thread.id, thread.cwd, session),
          inTerminal: thread.inTerminal,
        }))
      })

      /** Follows the session while the terminal holds it: until its pi exits or pier takes the thread back. */
      const followTerminal = Effect.fnUntraced(function* (hub: Hub, id: ThreadId) {
        const seen = yield* Ref.make(0)
        const poll = Effect.gen(function* () {
          const lock = (yield* readLocks)[id]
          if (lock === undefined || lock.holder === 'pier') return false
          if (lock.pid > 0 && !(yield* alive(lock.pid))) {
            yield* writeLock(id, null).pipe(Effect.ignore)
            return false
          }
          const file = yield* Ref.get(hub.path)
          const modified =
            file === null
              ? 0
              : yield* fs.stat(file).pipe(
                  Effect.map((info) => Option.match(info.mtime, { onNone: () => 0, onSome: (date) => date.getTime() })),
                  Effect.orElseSucceed(() => 0),
                )
          if (modified !== (yield* Ref.getAndSet(seen, modified))) yield* reload(hub).pipe(Effect.ignore)
          return true
        })
        yield* poll.pipe(Effect.repeat({ schedule: Schedule.spaced('1 second'), while: (going) => going }))
        yield* reload(hub).pipe(Effect.ignore)
        yield* update(hub, (thread) => ({ ...thread, inTerminal: false }))
      })

      const closeProcess = Effect.fnUntraced(function* (hub: Hub) {
        const running = yield* SynchronizedRef.getAndSet(hub.process, Option.none())
        if (Option.isSome(running)) yield* Scope.close(running.value.scope, Exit.void)
      })

      /** The thread's pi process, started with `args` (or on its session file) unless it already runs. */
      const processFor = Effect.fnUntraced(function* (hub: Hub, args: readonly string[] = []) {
        if ((yield* SubscriptionRef.get(hub.thread)).inTerminal) {
          return yield* new PiError({ message: 'This thread is open in pi in a terminal. Take over to use it here.' })
        }
        return yield* SynchronizedRef.modifyEffect(hub.process, (current) => {
          if (Option.isSome(current)) return Effect.succeed([current.value.pi, current] as const)
          return Effect.gen(function* () {
            const scope = yield* Scope.fork(layerScope, 'sequential')
            const cwd = (yield* SubscriptionRef.get(hub.thread)).cwd
            const file = yield* Ref.get(hub.path)
            const pi = yield* spawnPi(paths, cwd, file === null ? args : ['--session', file], onRecord(hub)).pipe(
              Scope.provide(scope),
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
            )
            yield* pi.exited.pipe(
              Effect.tap(() =>
                SynchronizedRef.update(hub.process, (now) =>
                  Option.isSome(now) && now.value.pi === pi ? Option.none() : now,
                ),
              ),
              Effect.flatMap((exit) =>
                Effect.flatMap(Clock.currentTimeMillis, (now) =>
                  update(hub, (thread) => piExited(thread, now, exit.log)),
                ),
              ),
              Effect.andThen(freeSlot(hub)),
              Effect.andThen(Scope.close(scope, Exit.void)),
              Effect.forkIn(layerScope),
            )
            return [pi, Option.some({ pi, scope })] as const
          })
        })
      })

      const runningProcess = Effect.fnUntraced(function* (hub: Hub) {
        return Option.getOrNull(Option.map(yield* SynchronizedRef.get(hub.process), (running) => running.pi))
      })

      /** Images go to pi as images and are kept for their thumbnails; other files are saved and named in the text. */
      const prepare = Effect.fnUntraced(function* (text: string, attachments: readonly Attachment[]) {
        const images = attachments
          .filter((file) => file.mimeType.startsWith('image/'))
          .map((file): ImageBlock => ({ type: 'image', data: file.data, mimeType: file.mimeType }))
        const files = attachments.filter((file) => !file.mimeType.startsWith('image/'))
        const fail = (cause: { readonly message: string }) =>
          new PiError({ message: `Could not save an attachment: ${cause.message}` })
        yield* fs.makeDirectory(imagesDir, { recursive: true }).pipe(Effect.mapError(fail))
        yield* Effect.forEach(images, (image) =>
          fs
            .writeFile(path.join(imagesDir, `${imageKey(image)}.${extensionOf(image.mimeType)}`), bytesOf(image.data))
            .pipe(Effect.mapError(fail)),
        )
        const saved = yield* Effect.forEach(files, (file) =>
          Effect.gen(function* () {
            const dir = path.join(paths.home, 'attachments', crypto.randomUUID())
            const target = path.join(dir, path.basename(file.name) || 'file')
            yield* fs.makeDirectory(dir, { recursive: true }).pipe(Effect.mapError(fail))
            yield* fs.writeFile(target, bytesOf(file.data)).pipe(Effect.mapError(fail))
            return target
          }),
        )
        return { message: withAttachedFiles(text, saved), images }
      })

      const placeOf = Effect.fnUntraced(function* (request: NewThread) {
        switch (request.placement._tag) {
          case 'Local':
            if (request.placement.branch !== null) yield* git.checkout(request.cwd, request.placement.branch)
            return request.cwd
          case 'Worktree':
            return yield* git.addWorktree(request.cwd, request.placement.base, request.text)
        }
      })

      const start = Effect.fn('Threads.start')(function* (request: NewThread, origin: AutoCondition) {
        const cwd = yield* placeOf(request)
        const { message, images } = yield* prepare(request.text, request.attachments)
        const hub = yield* makeHub(fromHistory(ThreadId.make('pending'), cwd, { entries: [], usage: NO_USAGE }), null)
        const pi = yield* processFor(hub, [
          '--pier-permission',
          request.permission,
          '--pier-codemode',
          request.codemode,
          '--pier-origin',
          origin,
          ...(request.guide === undefined ? [] : [`--${GUIDE_FLAG}`, request.guide]),
        ])
        if (request.model !== null) {
          yield* pi.request({ type: 'set_model', provider: request.model.provider, modelId: request.model.id })
        }
        if (request.level !== null) yield* pi.request({ type: 'set_thinking_level', level: request.level })
        const state = yield* pi.request({ type: 'get_state' }).pipe(Effect.flatMap(decode(PiState, 'get_state')))
        const id = ThreadId.make(state.sessionId)
        yield* SubscriptionRef.update(hub.thread, (thread) => ({ ...thread, id }))
        yield* Ref.set(hub.path, state.sessionFile ?? null)
        yield* SynchronizedRef.update(hubs, (map) => new Map([...map, [id, hub]]))
        yield* refresh(hub, pi)
        yield* pi.request({ type: 'prompt', message, ...(images.length === 0 ? {} : { images }) })
        return id
      })

      // pi records the parent in the child's session header through `new_session`, as it does for a fork; the model
      // is set after it, since the new session starts from pi's defaults.
      const spawn = Effect.fn('Threads.spawn')(function* (child: Spawn) {
        const parentId = ThreadId.make(child.link.parent)
        const parentHub = yield* hubFor(parentId)
        const parent = yield* SubscriptionRef.get(parentHub.thread)
        const parentFile = yield* Ref.get(parentHub.path)
        if (parentFile === null) return yield* new PiError({ message: 'pi has not written the parent thread yet' })
        const cwd = child.worktree ? yield* git.addWorktree(parent.cwd, null, child.link.name) : parent.cwd
        const hub = yield* makeHub(
          { ...fromHistory(ThreadId.make('pending'), cwd, { entries: [], usage: NO_USAGE }), agent: child.link },
          null,
        )
        const pi = yield* processFor(hub, [
          '--pier-permission',
          parent.pier?.permission ?? parent.settings?.permission ?? 'ask',
          '--pier-codemode',
          parent.pier?.codemode.setting ?? parent.settings?.codemode ?? 'default',
          '--pier-origin',
          'agent',
          `--${AGENT_FLAG}`,
          JSON.stringify(child.link),
        ])
        yield* pi.request({ type: 'new_session', parentSession: parentFile })
        const model = child.model ?? parent.selection
        const level = child.model === null ? parent.level : null
        if (model !== null) yield* pi.request({ type: 'set_model', provider: model.provider, modelId: model.id })
        if (level !== null) yield* pi.request({ type: 'set_thinking_level', level })
        yield* pi.request({ type: 'set_session_name', name: child.link.name })
        const state = yield* pi.request({ type: 'get_state' }).pipe(Effect.flatMap(decode(PiState, 'get_state')))
        const id = ThreadId.make(state.sessionId)
        const runs = yield* SynchronizedRef.modify(slots, (current) => claim(current, parentId, id, CHILD_SLOTS))
        yield* SubscriptionRef.update(hub.thread, (thread) => ({ ...thread, id, queued: !runs }))
        yield* Ref.set(hub.path, state.sessionFile ?? null)
        if (!runs) yield* Ref.set(hub.held, child.prompt)
        yield* SynchronizedRef.update(hubs, (map) => new Map([...map, [id, hub]]))
        yield* refresh(hub, pi)
        if (runs) yield* pi.request({ type: 'prompt', message: child.prompt })
        return id
      })

      const sameIds = (a: readonly ThreadId[], b: readonly ThreadId[]) =>
        a.length === b.length && a.every((id, index) => id === b[index])

      const children = (parent: ThreadId, deep: boolean) =>
        Stream.zipLatestAll(sessions.index, SubscriptionRef.changes(live)).pipe(
          Stream.map(([index, summaries]) => childrenOf(mergeThreads(index, summaries), parent, deep)),
          Stream.changesWith(sameIds),
          Stream.switchMap((ids) =>
            ids.length === 0
              ? Stream.succeed([])
              : Stream.zipLatestAll(
                  ...ids.map((id) =>
                    Stream.unwrap(Effect.map(hubFor(id), (hub) => SubscriptionRef.changes(hub.thread))).pipe(
                      Stream.map((thread) => [{ id, thread }]),
                      Stream.catchCause(() => Stream.succeed([])),
                    ),
                  ),
                ).pipe(Stream.map((found) => found.flat())),
          ),
        )

      const send = Effect.fn('Threads.send')(function* (
        id: ThreadId,
        text: string,
        attachments: readonly Attachment[],
        delivery: Delivery,
      ) {
        const hub = yield* hubFor(id)
        const pi = yield* processFor(hub)
        const { message, images } = yield* prepare(text, attachments)
        // A child the user writes to before it has a slot starts now.
        const held = yield* Ref.getAndSet(hub.held, null)
        if (held !== null) {
          const link = (yield* SubscriptionRef.get(hub.thread)).agent
          if (link !== null) yield* SynchronizedRef.update(slots, (current) => force(current, link.parent, id))
          yield* update(hub, (thread) => ({ ...thread, queued: false }))
          yield* pi.request({ type: 'prompt', message: held })
        }
        // A settled thread that gets a new message is open again.
        if ((yield* state.get).settled[id] !== undefined) {
          yield* state.settle(id, null).pipe(Effect.catch((error) => Effect.logWarning(error.message)))
        }
        // pi runs a prompt at once when idle and queues it by `streamingBehavior` while it works.
        yield* pi.request({
          type: 'prompt',
          message,
          ...(images.length === 0 ? {} : { images }),
          streamingBehavior: delivery === 'steer' ? 'steer' : 'followUp',
        })
      })

      // As pi documents for an interrupt: the queue is cleared first, or the abort would go on to run it. An abort waits
      // for the run to stop, which a dialog the run waits on never lets happen, so open dialogs are dismissed before it;
      // the queue goes back to the user without waiting for the run to wind down.
      const stop = Effect.fn('Threads.stop')(function* (id: ThreadId) {
        const hub = yield* hubFor(id)
        if ((yield* Ref.get(hub.held)) !== null) {
          yield* drop(hub, id)
          return EMPTY_QUEUE
        }
        const pi = yield* runningProcess(hub)
        if (pi === null) return EMPTY_QUEUE
        const cleared = yield* pi
          .request({ type: 'clear_queue' })
          .pipe(Effect.flatMap(decode(ClearedQueue, 'clear_queue')))
        const { asks } = yield* SubscriptionRef.get(hub.thread)
        yield* Effect.forEach(asks, (ask) => pi.notify({ type: 'extension_ui_response', id: ask.id, cancelled: true }))
        yield* update(hub, (current) => asks.reduce((thread, ask) => removeAsk(thread, ask.id), current))
        yield* pi.request({ type: 'abort' }).pipe(Effect.ignore, Effect.forkIn(layerScope))
        return cleared
      })

      /** A child that never got a slot is forgotten: pi wrote nothing for it. */
      const drop = Effect.fnUntraced(function* (hub: Hub, id: ThreadId) {
        const link = (yield* SubscriptionRef.get(hub.thread)).agent
        yield* Ref.set(hub.held, null)
        if (link !== null)
          yield* SynchronizedRef.modify(slots, (current) => free(current, link.parent, id, CHILD_SLOTS))
        yield* SynchronizedRef.update(hubs, (map) => new Map([...map].filter(([key]) => key !== id)))
        yield* SubscriptionRef.update(live, (map) => new Map([...map].filter(([key]) => key !== id)))
        yield* closeProcess(hub)
      })

      const retry = Effect.fn('Threads.retry')(function* (id: ThreadId, model: ModelRef | null) {
        const hub = yield* hubFor(id)
        const thread = yield* SubscriptionRef.get(hub.thread)
        if (thread.running) return
        const pi = yield* processFor(hub)
        if (model !== null) {
          const previous = thread.selection
          yield* Ref.set(hub.restoreModel, previous === null ? null : { ref: previous, level: thread.level })
          yield* pi.request({ type: 'set_model', provider: model.provider, modelId: model.id })
        }
        yield* pi.request({ type: 'prompt', message: `/${RETRY_COMMAND}` })
      })

      const release = Effect.fn('Threads.release')(function* (folder: string) {
        const all = [...(yield* SynchronizedRef.get(hubs)).values()]
        yield* Effect.forEach(
          all,
          (hub) =>
            Effect.gen(function* () {
              const thread = yield* SubscriptionRef.get(hub.thread)
              const inside = thread.cwd === folder || thread.cwd.startsWith(`${folder}/`)
              // A child waiting for a slot keeps its pi, which holds the session pi has not written yet.
              if (inside && !thread.running && !thread.queued) yield* closeProcess(hub)
            }),
          { discard: true },
        )
      })

      const openInTerminal = Effect.fn('Threads.openInTerminal')(function* (id: ThreadId) {
        const hub = yield* hubFor(id)
        const thread = yield* SubscriptionRef.get(hub.thread)
        if (thread.running) return yield* new PiError({ message: 'Stop the thread before opening it in a terminal.' })
        const file = yield* Ref.get(hub.path)
        if (file === null) return yield* new PiError({ message: 'pi has not written this thread yet' })
        yield* closeProcess(hub)
        yield* writeLock(id, { holder: 'terminal', pid: 0 })
        yield* update(hub, (current) => ({ ...current, inTerminal: true }))
        const env = `PIER_HOME=${shellQuote(paths.home)} PI_CODING_AGENT_DIR=${shellQuote(paths.agentDir)}`
        const pi = `${shellQuote(paths.pi)} -e ${shellQuote(paths.extension)} --pier-terminal --session ${shellQuote(file)}`
        yield* openTerminal(`cd ${shellQuote(thread.cwd)} && ${env} ${pi}`).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.tapError(() =>
            writeLock(id, null).pipe(
              Effect.ignore,
              Effect.andThen(update(hub, (current) => ({ ...current, inTerminal: false }))),
            ),
          ),
        )
        yield* followTerminal(hub, id).pipe(Effect.forkIn(layerScope))
      })

      const takeOver = Effect.fn('Threads.takeOver')(function* (id: ThreadId) {
        const hub = yield* hubFor(id)
        const lock = (yield* readLocks)[id]
        if (lock !== undefined) yield* writeLock(id, { ...lock, holder: 'pier' })
        yield* update(hub, (thread) => ({ ...thread, inTerminal: false }))
        yield* reload(hub)
      })

      const answer = Effect.fn('Threads.answer')(function* (id: ThreadId, askId: string, response: AskAnswer) {
        const hub = yield* hubFor(id)
        const pi = yield* runningProcess(hub)
        if (pi !== null) yield* pi.notify({ type: 'extension_ui_response', id: askId, ...responseFields(response) })
        yield* update(hub, (current) => removeAsk(current, askId))
      })

      /** Empties pi's queues and sends back what `keep` returns, steers first. */
      const requeue = Effect.fnUntraced(function* (id: ThreadId, keep: (queue: Queued) => Queued) {
        const pi = yield* runningProcess(yield* hubFor(id))
        if (pi === null) return
        const cleared = yield* pi
          .request({ type: 'clear_queue' })
          .pipe(Effect.flatMap(decode(ClearedQueue, 'clear_queue')))
        const next = keep(cleared)
        yield* Effect.forEach(next.steering, (message) => pi.request({ type: 'steer', message }), { discard: true })
        yield* Effect.forEach(next.followUp, (message) => pi.request({ type: 'follow_up', message }), { discard: true })
      })

      const promote = (id: ThreadId, index: number) =>
        requeue(id, (queue) => {
          const promoted = queue.followUp[index]
          return promoted === undefined
            ? queue
            : { steering: [...queue.steering, promoted], followUp: queue.followUp.toSpliced(index, 1) }
        })

      const remove = (id: ThreadId, kind: QueueKind, index: number) =>
        requeue(id, (queue) => ({ ...queue, [kind]: queue[kind].toSpliced(index, 1) }))

      const setModel = Effect.fn('Threads.setModel')(function* (
        id: ThreadId,
        model: ModelRef,
        level: ThinkingLevel | null,
      ) {
        const hub = yield* hubFor(id)
        const pi = yield* processFor(hub)
        yield* pi.request({ type: 'set_model', provider: model.provider, modelId: model.id })
        if (level !== null) yield* pi.request({ type: 'set_thinking_level', level })
        yield* refresh(hub, pi)
      })

      const rename = Effect.fn('Threads.rename')(function* (id: ThreadId, title: string) {
        const hub = yield* hubFor(id)
        const pi = yield* processFor(hub)
        yield* pi.request({ type: 'set_session_name', name: title })
      })

      /** Runs one of the pier extension's commands in the thread's pi. */
      const command = Effect.fnUntraced(function* (id: ThreadId, text: string) {
        const hub = yield* hubFor(id)
        const pi = yield* processFor(hub)
        yield* pi.request({ type: 'prompt', message: text })
      })

      const fork = Effect.fn('Threads.fork')(function* (id: ThreadId, entryId: string | null) {
        const hub = yield* hubFor(id)
        const file = yield* Ref.get(hub.path)
        if (file === null) return yield* new PiError({ message: 'pi has not written this thread yet' })
        const cwd = (yield* SubscriptionRef.get(hub.thread)).cwd
        const forked = yield* Effect.scoped(
          Effect.gen(function* () {
            const pi = yield* spawnPi(paths, cwd, ['--session', file], () => Effect.void)
            const prompts = yield* pi
              .request({ type: 'get_fork_messages' })
              .pipe(Effect.flatMap(decode(ForkMessages, 'get_fork_messages')))
            // pi forks before a prompt; the fork keeps the turn of `entryId`, so it is cut at the prompt after it.
            const index = prompts.messages.findIndex((message) => message.entryId === entryId)
            if (entryId !== null && index === -1) {
              return yield* new PiError({ message: `${entryId} is not a prompt of this thread` })
            }
            const next = entryId === null ? undefined : prompts.messages[index + 1]
            yield* pi.request(next === undefined ? { type: 'clone' } : { type: 'fork', entryId: next.entryId })
            return yield* pi.request({ type: 'get_state' }).pipe(Effect.flatMap(decode(PiState, 'get_state')))
          }),
        ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))
        yield* sessions.refresh
        return ThreadId.make(forked.sessionId)
      })

      const restore = Effect.fn('Threads.restore')(function* (id: ThreadId, checkpoint: string) {
        const hub = yield* hubFor(id)
        const thread = yield* SubscriptionRef.get(hub.thread)
        if (!checkpoint.startsWith(CHECKPOINT_REF_PREFIX) || !(yield* git.hasRef(thread.cwd, checkpoint))) {
          return yield* new GitError({ message: `${checkpoint} is not a checkpoint of this repository` })
        }
        if (thread.running) return yield* new PiError({ message: 'Stop the thread before restoring a checkpoint.' })
        const pi = yield* processFor(hub)
        // The extension reports a failure with an error notification, which pi sends before its response.
        const failures = yield* Effect.scoped(
          Effect.gen(function* () {
            const notices = yield* PubSub.subscribe(hub.notices)
            yield* pi.request({ type: 'prompt', message: `/pier-restore ${checkpoint}` })
            return (yield* PubSub.takeAll(notices)).filter((notice) => notice.startsWith(RESTORE_FAILED))
          }),
        )
        const failure = failures[0]
        if (failure !== undefined) return yield* new GitError({ message: failure.slice(RESTORE_FAILED.length) })
      })

      const image = Effect.fn('Threads.image')(function* (id: ThreadId, key: string) {
        if (!/^[0-9a-f]{32}$/.test(key)) return Option.none()
        const stored = yield* Effect.forEach(IMAGE_TYPES, (mimeType) =>
          fs.readFile(path.join(imagesDir, `${key}.${extensionOf(mimeType)}`)).pipe(
            Effect.map((data) => Option.some({ data, mimeType })),
            Effect.orElseSucceed(() => Option.none()),
          ),
        )
        const found = stored.find(Option.isSome)
        if (found !== undefined) return found
        // Images of prompts sent before the host kept them are read from the session itself.
        const info = yield* sessions.find(id).pipe(Effect.option)
        if (Option.isNone(info)) return Option.none()
        const session = yield* sessions.read(info.value.path).pipe(Effect.option)
        const block = Option.flatMap(session, (file) =>
          Option.fromNullishOr(
            file.entries
              .flatMap((entry) =>
                entry.type === 'message' && isUser(entry.message) && typeof entry.message.content !== 'string'
                  ? entry.message.content.filter(isImage)
                  : [],
              )
              .find((candidate) => imageKey(candidate) === key),
          ),
        )
        return Option.map(block, (image) => ({ data: bytesOf(image.data), mimeType: image.mimeType }))
      })

      return Threads.of({
        thread: (id) => Stream.unwrap(Effect.map(hubFor(id), (hub) => SubscriptionRef.changes(hub.thread))),
        start,
        spawn,
        children,
        send,
        stop,
        retry,
        release,
        openInTerminal,
        takeOver,
        answer,
        promote,
        remove,
        setModel,
        setPermission: (id, mode) => command(id, `/pier-permission ${mode}`),
        setCodemode: (id, setting) => command(id, `/pier-codemode ${setting}`),
        rename,
        fork,
        restore,
        image,
        live: SubscriptionRef.changes(live),
      })
    }),
  )
}

type Hub = {
  readonly thread: SubscriptionRef.SubscriptionRef<LiveThread>
  readonly process: SynchronizedRef.SynchronizedRef<Option.Option<Running>>
  /** The model a retry on another model replaced, set back once that run settles. */
  readonly restoreModel: Ref.Ref<{ readonly ref: ModelRef; readonly level: ThinkingLevel | null } | null>
  /** The session file, or null until pi reports it. */
  readonly path: Ref.Ref<string | null>
  /** Error notifications the extension sent. */
  readonly notices: PubSub.PubSub<string>
  /** The first prompt of a child that waits for a slot. */
  readonly held: Ref.Ref<string | null>
}

type Running = { readonly pi: PiProcess; readonly scope: Scope.Closeable }

type Queued = { readonly steering: readonly string[]; readonly followUp: readonly string[] }

const EMPTY_QUEUE: Queue = { steering: [], followUp: [] }

const decodeLocks = Schema.decodeUnknownOption(Schema.fromJsonString(TerminalLocks))

/** Whether the process `pid` still runs. */
function alive(pid: number): Effect.Effect<boolean> {
  return Effect.try(() => process.kill(pid, 0)).pipe(Effect.orElseSucceed(() => false))
}

const ASK_METHODS: readonly string[] = ['select', 'confirm', 'input', 'editor']

const makeHub = Effect.fnUntraced(function* (thread: LiveThread, path: string | null) {
  return {
    thread: yield* SubscriptionRef.make(thread),
    process: yield* SynchronizedRef.make<Option.Option<Running>>(Option.none()),
    restoreModel: yield* Ref.make<{ readonly ref: ModelRef; readonly level: ThinkingLevel | null } | null>(null),
    path: yield* Ref.make(path),
    notices: yield* PubSub.unbounded<string>(),
    held: yield* Ref.make<string | null>(null),
  } satisfies Hub
})

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const

function bytesOf(base64: string): Uint8Array {
  return Buffer.from(base64, 'base64')
}

function responseFields(answer: AskAnswer): { value?: string; confirmed?: boolean; cancelled?: boolean } {
  switch (answer._tag) {
    case 'Value':
      return { value: answer.value }
    case 'Confirmed':
      return { confirmed: answer.confirmed }
    case 'Permission':
      return { value: PERMISSION_OPTIONS[answer.decision] }
    case 'Cancelled':
      return { cancelled: true }
  }
}
