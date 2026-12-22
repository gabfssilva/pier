import { PreviewError } from '@pier/protocol'
import type { Cause, Scope } from 'effect'
import { Deferred, Effect, Option, PubSub, Queue, Ref, Schema, Stream } from 'effect'

export type CdpEvent = { readonly method: string; readonly params: unknown; readonly sessionId: string | null }

/** A DevTools protocol connection to a browser, with flat sessions for its tabs. */
export type Cdp = {
  readonly send: (
    method: string,
    params?: Readonly<Record<string, unknown>>,
    sessionId?: string | null,
  ) => Effect.Effect<unknown, PreviewError>
  /** The events the browser sends from now on, until the connection closes. */
  readonly events: Effect.Effect<Stream.Stream<CdpEvent>, never, Scope.Scope>
  /** Completes when the connection has closed. */
  readonly closed: Effect.Effect<void>
}

/** Opens the DevTools WebSocket at `url` for the life of the scope. */
export const connectCdp = Effect.fn('connectCdp')(function* (url: string) {
  const incoming = yield* Queue.unbounded<string, Cause.Done>()
  const socket = yield* Effect.acquireRelease(
    Effect.callback<WebSocket, PreviewError>((resume) => {
      const ws = new WebSocket(url)
      ws.onopen = () => resume(Effect.succeed(ws))
      ws.onerror = () => resume(Effect.fail(new PreviewError({ message: 'Could not connect to the browser.' })))
    }),
    (ws) => Effect.sync(() => ws.close()),
  )
  socket.onmessage = (event) => {
    if (typeof event.data === 'string') Queue.offerUnsafe(incoming, event.data)
  }
  socket.onclose = () => Queue.endUnsafe(incoming)
  socket.onerror = null

  const events = yield* PubSub.unbounded<CdpEvent>()
  const pending = yield* Ref.make<ReadonlyMap<number, Deferred.Deferred<unknown, PreviewError>>>(new Map())
  const counter = yield* Ref.make(0)
  const closed = yield* Deferred.make<void>()

  const settle = Effect.fnUntraced(function* (id: number, result: Effect.Effect<unknown, PreviewError>) {
    const waiting = yield* Ref.modify(pending, (map) => [map.get(id), new Map([...map].filter(([key]) => key !== id))])
    if (waiting !== undefined) yield* Deferred.complete(waiting, result)
  })

  yield* Stream.fromQueue(incoming).pipe(
    Stream.runForEach((text) =>
      Option.match(decodeMessage(text), {
        onNone: () => Effect.void,
        onSome: (message) => {
          if (message.id !== undefined) {
            return settle(
              message.id,
              message.error === undefined
                ? Effect.succeed(message.result)
                : Effect.fail(new PreviewError({ message: message.error.message })),
            )
          }
          if (message.method === undefined) return Effect.void
          return PubSub.publish(events, {
            method: message.method,
            params: message.params,
            sessionId: message.sessionId ?? null,
          })
        },
      }),
    ),
    Effect.ensuring(
      Effect.gen(function* () {
        yield* Deferred.succeed(closed, undefined)
        const waiting = yield* Ref.getAndSet(pending, new Map())
        const error = new PreviewError({ message: 'The browser closed its DevTools connection.' })
        yield* Effect.forEach(waiting.values(), (deferred) => Deferred.fail(deferred, error))
        yield* PubSub.shutdown(events)
      }),
    ),
    Effect.forkScoped,
  )

  const send = Effect.fnUntraced(function* (
    method: string,
    params: Readonly<Record<string, unknown>> = {},
    sessionId: string | null = null,
  ) {
    if (yield* Deferred.isDone(closed)) {
      return yield* new PreviewError({ message: 'The browser closed its DevTools connection.' })
    }
    const id = yield* Ref.updateAndGet(counter, (n) => n + 1)
    const reply = yield* Deferred.make<unknown, PreviewError>()
    yield* Ref.update(pending, (map) => new Map([...map, [id, reply]]))
    const message = JSON.stringify(sessionId === null ? { id, method, params } : { id, method, params, sessionId })
    yield* Effect.try({
      try: () => socket.send(message),
      catch: () => new PreviewError({ message: 'The browser closed its DevTools connection.' }),
    })
    return yield* Deferred.await(reply).pipe(
      Effect.timeoutOrElse({
        duration: '90 seconds',
        orElse: () => Effect.fail(new PreviewError({ message: `The browser did not answer ${method}.` })),
      }),
      Effect.ensuring(Ref.update(pending, (map) => new Map([...map].filter(([key]) => key !== id)))),
    )
  })

  return {
    send,
    events: Effect.map(PubSub.subscribe(events), Stream.fromSubscription),
    closed: Deferred.await(closed),
  } satisfies Cdp
})

/** The value of a `Runtime.evaluate` result, or the error the page threw. */
export function evaluated(result: unknown): Effect.Effect<unknown, PreviewError> {
  return Option.match(decodeEvaluated(result), {
    onNone: () => Effect.fail(new PreviewError({ message: 'The browser sent an evaluation result pier cannot read.' })),
    onSome: (decoded) =>
      decoded.exceptionDetails === undefined
        ? Effect.succeed(decoded.result.value)
        : Effect.fail(
            new PreviewError({
              message: decoded.exceptionDetails.exception?.description ?? decoded.exceptionDetails.text,
            }),
          ),
  })
}

const Message = Schema.Struct({
  id: Schema.optional(Schema.Number),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Unknown),
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Struct({ message: Schema.String })),
  sessionId: Schema.optional(Schema.String),
})

const decodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(Message))

const decodeEvaluated = Schema.decodeUnknownOption(
  Schema.Struct({
    result: Schema.Struct({ value: Schema.optional(Schema.Unknown) }),
    exceptionDetails: Schema.optional(
      Schema.Struct({
        text: Schema.String,
        exception: Schema.optional(Schema.Struct({ description: Schema.optional(Schema.String) })),
      }),
    ),
  }),
)
