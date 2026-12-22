import { ThreadId } from '@pier/protocol'
import { Effect, FileSystem, Layer, Option, Path, Schema } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { HostPaths } from '../HostPaths.ts'
import { WorkflowServices } from './handlers.ts'
import { Triggers } from './Triggers.ts'

/** What the pi extension posts when a trigger's slash command is typed in a thread. */
export const CommandRequest = Schema.Struct({
  command: Schema.String,
  args: Schema.String,
  cwd: Schema.String,
  threadId: Schema.NullOr(Schema.String),
})
export type CommandRequest = typeof CommandRequest.Type

/**
 * Webhook deliveries, authorized by the secret in their path, and the slash commands the pi extension forwards with the
 * host's token.
 */
export const WorkflowRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter
    const triggers = yield* Triggers
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { home } = yield* HostPaths

    yield* router.add(
      'POST',
      '/hooks/:secret/:name',
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const { secret, name } = yield* HttpRouter.params
        if (secret === undefined || name === undefined) return HttpServerResponse.empty({ status: 404 })
        const body = yield* request.arrayBuffer.pipe(Effect.orElseSucceed(() => new ArrayBuffer(0)))
        const status = yield* triggers.webhook(secret, name, new Uint8Array(body), request.headers)
        return HttpServerResponse.empty({ status })
      }),
    )

    // The host's token is the one it announced; local clients read it from the same file.
    const token = fs
      .readFileString(path.join(home, 'host.json'))
      .pipe(
        Effect.option,
        Effect.map(Option.flatMap(decodeAnnouncement)),
        Effect.map(Option.map((announcement) => announcement.token)),
      )

    yield* router.add(
      'POST',
      '/workflows/command',
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const expected = yield* token
        const given = request.headers.authorization?.replace(/^Bearer /, '')
        if (Option.isNone(expected) || given !== expected.value) return HttpServerResponse.empty({ status: 401 })
        const body = yield* HttpServerRequest.schemaBodyJson(CommandRequest).pipe(Effect.option)
        if (Option.isNone(body)) return HttpServerResponse.empty({ status: 400 })
        const { command, args, cwd, threadId } = body.value
        const result = yield* triggers.command(command, args, cwd, threadId === null ? null : ThreadId.make(threadId))
        return HttpServerResponse.text(result, { status: result === 'unknown' ? 404 : 200 })
      }),
    )
  }),
).pipe(Layer.provide(WorkflowServices))

const decodeAnnouncement = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ token: Schema.String })))
