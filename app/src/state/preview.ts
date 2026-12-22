import { useAtomSet } from '@effect/atom-react'
import type { BuiltinRequest, BuiltinResult, PreviewError, ThreadId, UserInput } from '@pier/protocol'
import { Cause, Effect, Exit, Option, Predicate, Schedule, Schema, Stream } from 'effect'
import { Atom } from 'effect/reactivity'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import { useCallback, useState } from 'react'
import { HostClient } from './HostClient.ts'

const reconnect = Schedule.spaced('1 second')

export type InspectorTab = 'changes' | 'history' | 'preview'

/** The inspector's tab for a thread, which a view or the palette can switch to Preview. */
export const inspectorTabAtom = Atom.family((_threadId: ThreadId) =>
  Atom.make<InspectorTab>('changes').pipe(Atom.keepAlive),
)

/** The thread's Preview tab: its targets, who holds each, and the one shown. */
export const previewAtom = Atom.family((threadId: ThreadId) =>
  HostClient.runtime.atom(
    Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchPreview', { threadId })))).pipe(
      Stream.retry(reconnect),
    ),
  ),
)

/** What a browser or device shows, while the viewer watches it; watching starts the target. */
export const framesAtom = Atom.family(
  ({ threadId, target }: { readonly threadId: ThreadId; readonly target: string }) =>
    HostClient.runtime.atom(
      Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchFrames', { threadId, target })))).pipe(
        Stream.retry(Schedule.spaced('3 seconds')),
      ),
    ),
)

export const previewCommand = {
  select: HostClient.mutation('SelectTarget'),
  takeControl: HostClient.mutation('TakeControl'),
  handBack: HostClient.mutation('HandBack'),
  resize: HostClient.mutation('ResizeView'),
  /** Unlike a mutation, a new call does not interrupt the one before, so keys typed in quick succession all arrive. */
  input: HostClient.runtime.fn(
    (payload: { readonly threadId: ThreadId; readonly target: string; readonly input: UserInput }) =>
      HostClient.use((client) => client('SendInput', payload)),
    { concurrent: true },
  ),
  install: HostClient.mutation('InstallTool'),
}

/**
 * Runs a preview command from a React event; the Preview tab shows a failure itself, since what failed (a browser
 * that will not open, a simulator that will not boot) belongs to the target.
 */
export function usePreviewCommand<Arg>(fn: Atom.AtomResultFn<Arg, void, PreviewError | RpcClientError>): {
  readonly run: (arg: Arg) => void
  readonly failure: string | null
} {
  const send = useAtomSet(fn, { mode: 'promiseExit' })
  const [failure, setFailure] = useState<string | null>(null)
  const run = useCallback(
    (arg: Arg) => {
      setFailure(null)
      void send(arg).then((exit) => {
        if (Exit.isFailure(exit)) setFailure(describePreviewFailure(exit.cause))
      })
    },
    [send],
  )
  return { failure, run }
}

export function describePreviewFailure(cause: Cause.Cause<PreviewError | RpcClientError>): string {
  return Option.match(Cause.findErrorOption(cause), {
    onNone: () => 'Something went wrong in pier.',
    onSome: (error) => (error._tag === 'PreviewError' ? error.message : "Can't reach the host."),
  })
}

/** Runs a built-in browser command in a webview and answers; pier's Electron shell relays DevTools commands. */
export type BuiltinRunner = (request: BuiltinRequest) => Promise<BuiltinResult>

/**
 * Carries the host's built-in browser commands to `runner` while mounted. Only the desktop shell has webviews, so the
 * web build never mounts it.
 */
export const builtinBridgeAtom = Atom.family((runner: BuiltinRunner) =>
  HostClient.runtime.atom(
    HostClient.use((client) =>
      client('BuiltinBridge', undefined).pipe(
        Stream.runForEach((request) =>
          Effect.promise(() => runner(request)).pipe(
            Effect.flatMap((result) => client('BuiltinReply', { id: request.id, result })),
            Effect.forkDetach,
          ),
        ),
      ),
    ).pipe(Effect.retry(reconnect)),
  ),
)

/** The desktop shell's DevTools relay for webviews, absent in a browser. */
export function shellCdp(): ((id: number, method: string, params: unknown) => Promise<unknown>) | null {
  const shell: unknown = Reflect.get(globalThis, 'pier')
  const cdp: unknown = Predicate.isObject(shell) ? Reflect.get(shell, 'cdp') : undefined
  if (!Predicate.isObject(shell) || !Predicate.isFunction(cdp)) return null
  return (id, method, params) => Promise.resolve(Reflect.apply(cdp, shell, [id, method, params]))
}

export const decodeJson = Schema.decodeUnknownOption(Schema.Json)
