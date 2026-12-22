import { createServer } from 'node:net'
import { PreviewError } from '@pier/protocol'
import { Clock, Effect, Option } from 'effect'
import { HttpClient } from 'effect/http'

/** A TCP port on 127.0.0.1 that nothing listens on right now. */
export const freePort = Effect.callback<number, PreviewError>((resume) => {
  const server = createServer()
  server.once('error', () => resume(Effect.fail(new PreviewError({ message: 'No free local port.' }))))
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    server.close(() =>
      resume(port === 0 ? Effect.fail(new PreviewError({ message: 'No free local port.' })) : Effect.succeed(port)),
    )
  })
})

/** GETs `url` and returns its JSON body, or none when nothing answers or the answer is not JSON. */
export const getJson = Effect.fn('getJson')(function* (url: string) {
  const client = yield* HttpClient.HttpClient
  return yield* client.get(url).pipe(
    Effect.flatMap((response) => response.json),
    Effect.timeout('2 seconds'),
    Effect.option,
  )
})

/** Retries `attempt` every 250 ms until it gives a value or `limitMs` passes. */
export const poll = Effect.fn('poll')(function* <A, E, R>(
  attempt: Effect.Effect<Option.Option<A>, E, R>,
  limitMs: number,
) {
  const start = yield* Clock.currentTimeMillis
  while ((yield* Clock.currentTimeMillis) - start < limitMs) {
    const value = yield* attempt
    if (Option.isSome(value)) return value
    yield* Effect.sleep('250 millis')
  }
  return Option.none<A>()
})
