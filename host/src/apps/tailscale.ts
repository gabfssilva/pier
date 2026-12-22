// Install on phone: tailscale serves an app over HTTPS on the Mac's tailnet name, a port of its own per app.
import { AppError } from '@pier/protocol'
import { Duration, Effect, Option, Schema } from 'effect'
import { lastLine, run } from '../command.ts'
import { TAILNET_PREFIX, type Tailnet } from './serve.ts'

/** The first HTTPS port an app gets on the tailnet; tailscale serves 443 for whatever else the user serves. */
const FIRST_PORT = 8443

/** The tailscale CLI: `PIER_TAILSCALE`, the Mac app's, or `tailscale` from the PATH. */
export function tailscaleBinary(env: string | undefined, appInstalled: boolean): string {
  if (env !== undefined && env !== '') return env
  return appInstalled ? APP_CLI : 'tailscale'
}

export const APP_CLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'

/** The lowest port from 8443 up that neither tailscale serves already nor another app has. */
export function freePort(taken: ReadonlySet<number>): number {
  let port = FIRST_PORT
  while (taken.has(port)) port += 1
  return port
}

/** The address an app has in the tailnet. */
export function tailnetUrl(dnsName: string, port: number): string {
  return `https://${dnsName}:${port}/`
}

/**
 * Serves app `id` of the apps server on `appsPort` through tailscale, keeping the port it had; answers the tailnet as it
 * now is, with the app's port.
 */
export const serveApp = Effect.fn('serveApp')(function* (
  cli: string,
  id: string,
  appsPort: number,
  known: Tailnet | null,
) {
  const status = yield* tailscale(cli, ['status', '--json'])
  if (status.code !== 0) {
    return yield* new AppError({ message: lastLine(status.stderr) || 'Tailscale did not answer.' })
  }
  const self = Option.getOrNull(decodeStatus(status.stdout))
  if (self === null || self.BackendState !== 'Running') {
    return yield* new AppError({ message: 'Tailscale is not connected on this Mac.' })
  }
  const dnsName = self.Self.DNSName.replace(/\.$/, '')
  if (dnsName === '') return yield* new AppError({ message: 'This Mac has no name in the tailnet.' })

  const ports = known?.dnsName === dnsName ? known.ports : {}
  const current = ports[id]
  const port =
    current ??
    freePort(
      new Set([
        ...Object.values(ports),
        ...Option.match(decodeServed((yield* tailscale(cli, ['serve', 'status', '--json'])).stdout), {
          onNone: () => [],
          onSome: (served) => Object.keys(served.TCP ?? {}).map(Number),
        }),
      ]),
    )

  const served = yield* tailscale(cli, [
    'serve',
    '--bg',
    `--https=${port}`,
    `http://127.0.0.1:${appsPort}${TAILNET_PREFIX}${id}`,
  ])
  if (served.code !== 0) {
    return yield* new AppError({
      message: lastLine(served.stderr) || lastLine(served.stdout) || 'Tailscale did not serve the app.',
    })
  }
  return { dnsName, ports: { ...ports, [id]: port } } satisfies Tailnet
})

/** Runs the CLI, which waits forever when Serve is off for the tailnet, so it gets a deadline. */
function tailscale(cli: string, args: readonly string[]) {
  return run(cli, args).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(15),
      orElse: () =>
        Effect.fail(
          new AppError({ message: 'Tailscale did not answer in time. Check that Serve is on for your tailnet.' }),
        ),
    }),
    Effect.catchTag('PlatformError', (error) =>
      Effect.fail(new AppError({ message: `Could not run tailscale: ${error.message}` })),
    ),
  )
}

const decodeStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ BackendState: Schema.String, Self: Schema.Struct({ DNSName: Schema.String }) }),
  ),
)

const decodeServed = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ TCP: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)) })),
)
