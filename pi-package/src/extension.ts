// The pier pi package's extension: `/pier` starts the host if none is running, installs or updates pier.app to the
// package's version from its GitHub Release, and opens it.
import { homedir } from 'node:os'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { NodeServices } from '@effect/platform-node'
import { Cause, Effect, Exit, Layer, Path, Schema } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { run } from '../../host/src/command.ts'
import { type AppProgress, installApp, installedVersion } from '../../host/src/updates/PierApp.ts'
import { macArch, RELEASES_URL } from '../../host/src/updates/release.ts'
import { ensureHost, packageLayout, pierHome } from './launch.ts'

export default function pier(pi: ExtensionAPI) {
  pi.registerCommand('pier', {
    description: 'Open pier, the desktop app for pi',
    handler: async (_args, ctx) => {
      const status = (text: string | undefined) => Effect.sync(() => ctx.ui.setStatus('pier', text))
      const exit = await Effect.runPromiseExit(
        openPier(status).pipe(
          Effect.ensuring(status(undefined)),
          Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
        ),
      )
      if (Exit.isFailure(exit)) ctx.ui.notify(Cause.pretty(exit.cause), 'error')
      else ctx.ui.notify(exit.value, 'info')
    },
  })
}

const openPier = Effect.fn('openPier')(function* (status: (text: string) => Effect.Effect<void>) {
  const path = yield* Path.Path
  const layout = yield* packageLayout
  yield* status('Starting the pier host…')
  const host = yield* ensureHost(layout)
  const arch = macArch(process.arch)
  if (process.platform !== 'darwin' || arch === null) {
    return `The pier host is running at ${host.url}. The pier window is a macOS app; add this machine as a remote from it.`
  }

  const app = path.join(process.env.PIER_APPS_DIR ?? path.join(homedir(), 'Applications'), 'pier.app')
  if ((yield* installedVersion(app)) !== layout.version) {
    yield* installApp({
      version: layout.version,
      arch,
      app,
      work: path.join(pierHome(), 'updates'),
      releasesUrl: process.env.PIER_RELEASES_URL ?? RELEASES_URL,
      onProgress: (progress) => status(describe(progress, layout.version, path.dirname(app))),
    })
  }

  const env = process.env.PIER_HOME === undefined ? [] : ['--env', `PIER_HOME=${process.env.PIER_HOME}`]
  const opened = yield* run('open', [...env, app])
  if (opened.code !== 0) return yield* new OpenError({ message: `Could not open ${app}: ${opened.stderr.trim()}` })
  return `pier ${layout.version} is open.`
})

class OpenError extends Schema.TaggedError<OpenError>()('OpenError', { message: Schema.String }) {}

function describe(progress: AppProgress, version: string, dir: string): string {
  switch (progress._tag) {
    case 'Downloading':
      return progress.fraction === null
        ? `Downloading pier ${version}…`
        : `Downloading pier ${version}… ${Math.round(progress.fraction * 100)}%`
    case 'Verifying':
      return 'Verifying pier.app…'
    case 'Installing':
      return `Installing pier.app to ${dir}…`
  }
}
