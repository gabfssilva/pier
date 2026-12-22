// `node dist/launch.mjs [--after <pid>]`: makes sure a host of this package is running and prints its announcement as
// JSON. pier.app runs it when it finds no host, the Mac runs it on a remote over SSH, and a host that updated pier runs
// it with `--after` its own pid, so the new host starts once the old one has exited.
import { NodeRuntime, NodeServices } from '@effect/platform-node'
import { Console, Effect, Layer, Schedule } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { ensureHost, packageLayout } from './launch.ts'

const after = process.argv.indexOf('--after')
const previous = after === -1 ? null : Number(process.argv[after + 1])

const exited = (pid: number) =>
  Effect.sync(() => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return true
    }
  }).pipe(Effect.repeat({ until: (gone) => gone, schedule: Schedule.spaced('200 millis') }))

;(previous === null ? Effect.void : exited(previous).pipe(Effect.timeout('10 minutes'), Effect.ignore)).pipe(
  Effect.andThen(packageLayout),
  Effect.flatMap(ensureHost),
  Effect.flatMap((host) => Console.log(JSON.stringify(host))),
  Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
  NodeRuntime.runMain,
)
