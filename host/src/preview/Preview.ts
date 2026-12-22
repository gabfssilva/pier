import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import type {
  AgentCall,
  AgentEvent,
  BuiltinCommand,
  BuiltinRequest,
  BuiltinResult,
  BuiltinTab,
  Frame,
  PreviewState,
  PreviewTarget,
  TargetState,
  ThreadId,
  UserInput,
} from '@pier/protocol'
import { PreviewError, targetLabel } from '@pier/protocol'
import type { Cause } from 'effect'
import {
  Context,
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Option,
  type Path,
  Queue,
  Schedule,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
  SynchronizedRef,
} from 'effect'
import type { HttpClient } from 'effect/http'
import type { ChildProcessSpawner } from 'effect/process'
import { HostPaths } from '../HostPaths.ts'
import { Sessions } from '../Sessions.ts'
import { Threads } from '../Threads.ts'
import type { AndroidDevice, Androids } from './android.ts'
import { androidKey, findAndroidSdk, makeAndroids, pickAndroid } from './android.ts'
import { toolFolders } from './axe.ts'
import type { PageDriver, Progress } from './browser.ts'
import { cdpPageDriver, runBrowserAction } from './browser.ts'
import { discoverChromium, makeChromium } from './chromium.ts'
import { forwardInput, runDeviceAction } from './device.ts'
import { pngImage, scaleTo } from './images.ts'
import { makeSafari } from './safari.ts'
import type { SimDevice } from './simulator.ts'
import { listSimulators, makeSimulators, pickSimulator } from './simulator.ts'
import type { Model } from './targets.ts'
import {
  androidId,
  EMPTY_MODEL,
  mayUse,
  profileOf,
  releaseFinished,
  resolveTarget,
  SAFARI_ID,
  scopeKey,
  simulatorId,
  targetsOf,
  viewOf,
} from './targets.ts'

/** Browsers, simulators and devices pi and the user share through the Preview tab. */
export class Preview extends Context.Service<
  Preview,
  {
    /** The thread's Preview tab, then every change to it. */
    readonly watch: (threadId: ThreadId) => Stream.Stream<PreviewState>
    readonly select: (threadId: ThreadId, target: string) => Effect.Effect<void, PreviewError>
    /** The user takes the target; pi's next call on it waits until they hand it back. */
    readonly takeControl: (threadId: ThreadId, target: string) => Effect.Effect<void, PreviewError>
    readonly handBack: (threadId: ThreadId, target: string) => Effect.Effect<void, PreviewError>
    /** What the target shows, for the frame viewer; watching starts the target. */
    readonly frames: (threadId: ThreadId, target: string) => Stream.Stream<Frame, PreviewError>
    readonly resize: (
      threadId: ThreadId,
      target: string,
      size: { readonly width: number; readonly height: number; readonly scale: number },
    ) => Effect.Effect<void, PreviewError>
    readonly input: (threadId: ThreadId, target: string, input: UserInput) => Effect.Effect<void, PreviewError>
    /** Installs what the target needs for input, then sends `retry`. */
    readonly install: (threadId: ThreadId, target: string, retry: UserInput | null) => Effect.Effect<void, PreviewError>
    /** Runs one of pi's tool calls: progress while it works, then what happened. */
    readonly run: (threadId: ThreadId, call: AgentCall) => Stream.Stream<AgentEvent, PreviewError>
    /** The built-in browser's commands, for a desktop window to run in its webviews. */
    readonly bridge: Stream.Stream<BuiltinRequest>
    readonly reply: (id: string, result: BuiltinResult) => Effect.Effect<void>
  }
>()('pier/Preview') {
  static readonly layer = Layer.effect(
    Preview,
    Effect.gen(function* () {
      const { home } = yield* HostPaths
      const threads = yield* Threads
      const sessions = yield* Sessions
      const fs = yield* FileSystem.FileSystem
      const services = yield* Effect.context<
        ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path | HttpClient.HttpClient
      >()
      const model = yield* SubscriptionRef.make<Model>({
        ...EMPTY_MODEL,
        home,
        safari: yield* fs.exists('/Applications/Safari.app').pipe(Effect.orElseSucceed(() => false)),
      })
      const update = (f: (current: Model) => Model) => SubscriptionRef.update(model, f)
      const setState = (key: string, state: TargetState) =>
        update((current) => ({ ...current, states: new Map([...current.states, [key, state]]) }))

      const chromium = yield* makeChromium(home, (app, threadId, state) => setState(`${threadId}/${app.id}`, state))
      const safari = yield* makeSafari((threadId, state) => setState(`${threadId}/${SAFARI_ID}`, state))
      const simulators = yield* makeSimulators(
        (device, state) => setState(simulatorId(device), state),
        toolFolders(process.env.PATH),
        (setup) => update((current) => ({ ...current, simulatorSetup: setup })),
      )
      const sdk = yield* findAndroidSdk(process.env, homedir())
      const androids: Androids | null =
        sdk === null ? null : yield* makeAndroids(sdk, (device, state) => setState(androidId(device), state))

      const scale = (png: Uint8Array, width: number) => scaleTo(png, width).pipe(Effect.provideContext(services))

      const lastRefresh = yield* SynchronizedRef.make(0)
      /** Finds the configured browser, the simulator and the Android device to offer, at most every five seconds. */
      const refresh = SynchronizedRef.modifyEffect(lastRefresh, (last) =>
        Effect.gen(function* () {
          const now = Date.now()
          if (now - last < 5000) return [undefined, last] as const
          const current = yield* SubscriptionRef.get(model)
          const app = yield* discoverChromium(home).pipe(Effect.orElseSucceed(() => null))
          const simulator = pickSimulator(
            yield* listSimulators.pipe(Effect.orElseSucceed((): readonly SimDevice[] => [])),
            current.simulator?.udid ?? null,
          )
          const android =
            androids === null
              ? null
              : pickAndroid(
                  yield* androids.list.pipe(Effect.orElseSucceed((): readonly AndroidDevice[] => [])),
                  current.android === null ? null : androidKey(current.android),
                )
          yield* update((latest) => ({ ...latest, chromium: app, simulator, android }))
          if (simulator !== null) yield* simulators.publish(simulator)
          if (android !== null && androids !== null) yield* androids.publish(android)
          return [undefined, now] as const
        }),
      ).pipe(Effect.provideContext(services))
      yield* Effect.forkScoped(refresh)

      // pi holds a target from its first call until its thread stops working.
      yield* threads.live.pipe(
        Stream.runForEach((live) =>
          update((current) => ({
            ...current,
            folders: new Map([
              ...current.folders,
              ...[...live].map(([threadId, summary]) => [threadId, summary.cwd] as const),
            ]),
            holds: releaseFinished(current.holds, (threadId) => live.get(threadId)?.status === 'working'),
          })),
        ),
        Effect.forkScoped,
      )

      /** The thread's folder, whose project names its built-in browser profile, for threads the host has not loaded. */
      const learnFolder = (threadId: ThreadId) =>
        Effect.gen(function* () {
          if ((yield* SubscriptionRef.get(model)).folders.has(threadId)) return
          const info = yield* Effect.option(sessions.find(threadId))
          if (Option.isSome(info)) {
            yield* update((current) => ({
              ...current,
              folders: new Map([...current.folders, [threadId, info.value.cwd]]),
            }))
          }
        })

      const targetOf = Effect.fnUntraced(function* (threadId: ThreadId, id: string) {
        const target = targetsOf(yield* SubscriptionRef.get(model), threadId).find((candidate) => candidate.id === id)
        if (target === undefined) return yield* new PreviewError({ message: `There is no preview target ${id}.` })
        return target
      })

      // The built-in browser runs in the desktop app's webviews; its DevTools commands travel through a bridge.
      const bridges = yield* SynchronizedRef.make<readonly Queue.Queue<BuiltinRequest, Cause.Done>[]>([])
      const pending = yield* SynchronizedRef.make<ReadonlyMap<string, Deferred.Deferred<BuiltinResult>>>(new Map())
      const builtin = Effect.fnUntraced(function* (threadId: ThreadId, command: BuiltinCommand) {
        const bridge = (yield* SynchronizedRef.get(bridges)).at(-1)
        if (bridge === undefined) {
          return yield* new PreviewError({
            message: 'The built-in browser runs in the pier desktop app; open it first.',
          })
        }
        const id = randomUUID()
        const reply = yield* Deferred.make<BuiltinResult>()
        yield* SynchronizedRef.update(pending, (map) => new Map([...map, [id, reply]]))
        const current = yield* SubscriptionRef.get(model)
        const profile = profileOf(current.folders.get(threadId) ?? '', current.home)
        yield* Queue.offer(bridge, { id, threadId, profile, command })
        const result = yield* Deferred.await(reply).pipe(
          Effect.timeoutOrElse({
            duration: '90 seconds',
            orElse: () => Effect.fail(new PreviewError({ message: 'The built-in browser did not answer.' })),
          }),
          Effect.ensuring(SynchronizedRef.update(pending, (map) => new Map([...map].filter(([key]) => key !== id)))),
        )
        if (result._tag === 'Failed') return yield* new PreviewError({ message: result.message })
        return result
      })
      const builtinDriver = (threadId: ThreadId): PageDriver =>
        cdpPageDriver(
          (method, params = {}) =>
            Effect.gen(function* () {
              const json = yield* encodeJson(params).pipe(
                Effect.mapError(() => new PreviewError({ message: `${method} got parameters that are not JSON.` })),
              )
              const result = yield* builtin(threadId, { _tag: 'Cdp', method, params: json })
              return result._tag === 'Ok' ? result.value : null
            }),
          (op) =>
            Effect.map(builtin(threadId, { _tag: 'Tabs', op }), (result): readonly BuiltinTab[] =>
              result._tag === 'Tabs' ? result.tabs : [],
            ),
          scale,
        )

      const pageDriver = (threadId: ThreadId, target: PreviewTarget) =>
        Effect.gen(function* () {
          switch (target._tag) {
            case 'Builtin':
              return builtinDriver(threadId)
            case 'Chromium': {
              const app = (yield* SubscriptionRef.get(model)).chromium
              if (app === null) return yield* new PreviewError({ message: `${target.name} is not offered anymore.` })
              return yield* chromium.driver(app, threadId, scale)
            }
            case 'Safari':
              return safari.driver(threadId, scale)
            case 'Simulator':
            case 'Android':
              return yield* new PreviewError({ message: `${targetLabel(target)} is a device, not a browser.` })
          }
        })

      const deviceDriver = (target: PreviewTarget) =>
        Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(model)
          if (target._tag === 'Simulator' && current.simulator !== null) return simulators.driver(current.simulator)
          if (target._tag === 'Android' && current.android !== null && androids !== null) {
            return androids.driver(current.android)
          }
          return yield* new PreviewError({ message: `${targetLabel(target)} is not a device pier can drive.` })
        })

      /** Waits until pi in `threadId` may use the target, then holds it. */
      const acquire = (threadId: ThreadId, target: PreviewTarget, progress: Progress) => {
        const key = scopeKey(threadId, target)
        const tryHold = SubscriptionRef.modify(model, (current): readonly [boolean, Model] => {
          if (!mayUse(current.holds, key, threadId)) return [false, current]
          return [true, { ...current, holds: new Map([...current.holds, [key, { holder: 'agent', threadId }]]) }]
        })
        return Effect.gen(function* () {
          if (yield* tryHold) return
          const hold = (yield* SubscriptionRef.get(model)).holds.get(key)
          yield* progress(
            hold?.holder === 'user'
              ? `Waiting for you to hand back ${targetLabel(target)}`
              : `Waiting for ${targetLabel(target)}`,
          )
          yield* SubscriptionRef.changes(model).pipe(
            Stream.mapEffect(() => tryHold),
            Stream.filter((held) => held),
            Stream.runHead,
          )
        })
      }

      const runCall = (threadId: ThreadId, call: AgentCall, progress: Progress) =>
        Effect.gen(function* () {
          yield* refresh
          yield* learnFolder(threadId)
          const kind = call._tag === 'Browser' ? 'browser' : 'device'
          const target = resolveTarget(yield* SubscriptionRef.get(model), threadId, kind, call.target)
          if (target === null) {
            return yield* new PreviewError({
              message:
                call.target === null
                  ? `No ${kind === 'browser' ? 'browser' : 'simulator or device'} is available.`
                  : `There is no ${kind} called ${call.target}.`,
            })
          }
          yield* update((current) => ({ ...current, selected: new Map([...current.selected, [threadId, target.id]]) }))
          yield* acquire(threadId, target, progress)
          const result =
            call._tag === 'Browser'
              ? yield* runBrowserAction(yield* pageDriver(threadId, target), call.action, progress, pngImage)
              : yield* runDeviceAction(yield* deviceDriver(target), call.action, progress)
          return { ...result, label: targetLabel(target) }
        })

      const frames = (threadId: ThreadId, target: PreviewTarget): Stream.Stream<Frame, PreviewError> => {
        switch (target._tag) {
          case 'Builtin':
            return Stream.fail(new PreviewError({ message: 'The built-in browser shows in the app itself.' }))
          case 'Chromium':
            return Stream.unwrap(
              Effect.map(SubscriptionRef.get(model), (current) =>
                current.chromium === null ? Stream.empty : chromium.frames(current.chromium, threadId),
              ),
            )
          case 'Safari':
            return Stream.unwrap(
              Effect.as(
                safari.start(threadId),
                Stream.fromEffectSchedule(safari.frame(threadId), Schedule.spaced('400 millis')),
              ),
            )
          case 'Simulator':
          case 'Android':
            return Stream.unwrap(
              Effect.map(SubscriptionRef.get(model), (current) => {
                if (target._tag === 'Simulator' && current.simulator !== null) {
                  return simulators.frames(current.simulator)
                }
                if (target._tag === 'Android' && current.android !== null && androids !== null) {
                  return androids.frames(current.android)
                }
                return Stream.empty
              }),
            )
        }
      }

      // The user's input runs in the order it came, so keys typed in quick succession arrive in order.
      const inputLock = yield* Semaphore.make(1)
      const input = (threadId: ThreadId, id: string, value: UserInput) =>
        Effect.gen(function* () {
          const target = yield* targetOf(threadId, id)
          const current = yield* SubscriptionRef.get(model)
          if (current.holds.get(scopeKey(threadId, target))?.holder === 'agent') {
            return yield* new PreviewError({ message: `pi is using ${targetLabel(target)}; take control first.` })
          }
          switch (target._tag) {
            case 'Builtin':
              return
            case 'Safari':
              return yield* new PreviewError({ message: 'Safari is view only here; use its own window.' })
            case 'Chromium':
              if (current.chromium !== null) yield* chromium.input(current.chromium, threadId, value)
              return
            case 'Simulator':
            case 'Android':
              return yield* forwardInput(yield* deviceDriver(target), value)
          }
        }).pipe(inputLock.withPermits(1))

      const hold = (threadId: ThreadId, id: string, holder: 'user' | null) =>
        Effect.gen(function* () {
          const target = yield* targetOf(threadId, id)
          const key = scopeKey(threadId, target)
          yield* update((current) => {
            const holds = new Map(current.holds)
            if (holder === null) holds.delete(key)
            else holds.set(key, { holder, threadId })
            return { ...current, holds }
          })
        })

      return Preview.of({
        watch: (threadId) =>
          Stream.unwrap(
            Effect.as(
              Effect.andThen(learnFolder(threadId), Effect.forkDetach(refresh)),
              SubscriptionRef.changes(model).pipe(
                Stream.map((current) => viewOf(current, threadId)),
                Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
              ),
            ),
          ),
        select: (threadId, id) =>
          Effect.flatMap(targetOf(threadId, id), (target) =>
            update((current) => ({ ...current, selected: new Map([...current.selected, [threadId, target.id]]) })),
          ),
        takeControl: (threadId, id) => hold(threadId, id, 'user'),
        handBack: (threadId, id) => hold(threadId, id, null),
        frames: (threadId, id) =>
          Stream.unwrap(Effect.map(targetOf(threadId, id), (target) => frames(threadId, target))),
        resize: (threadId, id, size) =>
          Effect.gen(function* () {
            const target = yield* targetOf(threadId, id)
            const app = (yield* SubscriptionRef.get(model)).chromium
            if (target._tag === 'Chromium' && app !== null) yield* chromium.resize(app, threadId, size)
          }),
        input,
        install: (threadId, id, retry) =>
          Effect.gen(function* () {
            const target = yield* targetOf(threadId, id)
            if (target._tag !== 'Simulator') {
              return yield* new PreviewError({ message: `${targetLabel(target)} needs nothing installed.` })
            }
            yield* simulators.install
            if (retry !== null) yield* input(threadId, id, retry)
          }),
        run: (threadId, call) =>
          Stream.callback<AgentEvent, PreviewError>((queue) =>
            runCall(threadId, call, (text) => Queue.offer(queue, { _tag: 'Progress', text }).pipe(Effect.asVoid)).pipe(
              Effect.flatMap((result) =>
                Queue.offer(queue, { _tag: 'Done', text: result.text, image: result.image, target: result.label }),
              ),
              Effect.andThen(Queue.end(queue)),
            ),
          ),
        bridge: Stream.callback<BuiltinRequest>((queue) =>
          Effect.acquireRelease(
            Effect.andThen(
              SynchronizedRef.update(bridges, (list) => [...list, queue]),
              update((current) => ({ ...current, bridges: current.bridges + 1 })),
            ),
            () =>
              Effect.andThen(
                SynchronizedRef.update(bridges, (list) => list.filter((other) => other !== queue)),
                update((current) => ({ ...current, bridges: current.bridges - 1 })),
              ),
          ),
        ),
        reply: (id, result) =>
          Effect.flatMap(SynchronizedRef.get(pending), (map) => {
            const waiting = map.get(id)
            return waiting === undefined ? Effect.void : Deferred.succeed(waiting, result).pipe(Effect.asVoid)
          }),
      })
    }),
  )
}

const encodeJson = Schema.decodeUnknownEffect(Schema.Json)
