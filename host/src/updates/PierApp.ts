import { createHash } from 'node:crypto'
import { Effect, FileSystem, Path, Ref, Schema, Stream } from 'effect'
import { HttpClient } from 'effect/http'
import type { ChildProcessSpawner } from 'effect/process'
import { run } from '../command.ts'
import { appAsset, assetUrl, digestOf, MANIFEST, type MacArch } from './release.ts'

/** The Apple team pier.app is signed by; an app signed by anyone else is not installed. */
export const TEAM_ID = '4G3KN44SFU'

/** pier.app could not be downloaded, did not match the release, or could not be put in place. */
export class AppInstallError extends Schema.TaggedError<AppInstallError>()('AppInstallError', {
  message: Schema.String,
}) {}

/** What an install is doing; a download reports the fraction received when the server says the size. */
export type AppProgress =
  | { readonly _tag: 'Downloading'; readonly fraction: number | null }
  | { readonly _tag: 'Verifying' }
  | { readonly _tag: 'Installing' }

/** The version of the pier.app at `app`, or null when none is there. */
export const installedVersion = Effect.fn('installedVersion')(function* (app: string) {
  const path = yield* Path.Path
  const plist = path.join(app, 'Contents', 'Info.plist')
  const { stdout, code } = yield* run('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist]).pipe(
    Effect.orElseSucceed(() => ({ stdout: '', stderr: '', code: 1 })),
  )
  return code === 0 && stdout.trim() !== '' ? stdout.trim() : null
})

/**
 * Downloads the pier.app of release `v<version>`, checks the zip against the release's SHA-256 manifest and the app
 * against pier's Developer ID and notarization, then puts it at `app`, replacing the one there. `work` holds the
 * download and must be on the same volume as `app`.
 */
export const installApp = Effect.fn('installApp')(function* (options: {
  readonly version: string
  readonly arch: MacArch
  readonly app: string
  readonly work: string
  readonly releasesUrl: string
  readonly onProgress: (progress: AppProgress) => Effect.Effect<void>
}): Effect.fn.Return<
  void,
  AppInstallError,
  FileSystem.FileSystem | Path.Path | HttpClient.HttpClient | ChildProcessSpawner.ChildProcessSpawner
> {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
  const asset = appAsset(options.version, options.arch)
  const fail = (message: string) => new AppInstallError({ message })
  const failed = (doing: string) => (cause: { readonly message: string }) => fail(`${doing}: ${cause.message}`)
  function check(command: ReturnType<typeof run>, message: string) {
    return command.pipe(
      Effect.mapError(failed(message)),
      Effect.flatMap(({ code, stderr }) =>
        code === 0 ? Effect.void : Effect.fail(fail(`${message}: ${stderr.trim().split('\n').at(-1) ?? ''}`)),
      ),
    )
  }

  yield* options.onProgress({ _tag: 'Downloading', fraction: null })
  const manifest = yield* client.get(assetUrl(options.releasesUrl, options.version, MANIFEST)).pipe(
    Effect.flatMap((response) => response.text),
    Effect.mapError(failed(`Could not read the manifest of pier ${options.version}`)),
  )
  const expected = digestOf(manifest, asset)
  if (expected === null) return yield* fail(`pier ${options.version} has no ${asset} in its manifest`)

  yield* fs
    .makeDirectory(options.work, { recursive: true })
    .pipe(Effect.mapError(failed('Could not prepare the download')))
  const download = yield* fs
    .makeTempDirectory({ directory: options.work, prefix: 'pier-' })
    .pipe(Effect.mapError(failed('Could not prepare the download')))
  const zip = path.join(download, asset)

  const digest = yield* Effect.gen(function* () {
    const response = yield* client.get(assetUrl(options.releasesUrl, options.version, asset))
    const total = Number(response.headers['content-length'] ?? Number.NaN)
    const hash = createHash('sha256')
    const received = yield* Ref.make(0)
    const reported = yield* Ref.make(-1)
    yield* response.stream.pipe(
      Stream.tap((chunk) =>
        Effect.gen(function* () {
          hash.update(chunk)
          if (!(total > 0)) return
          const percent = Math.floor(
            ((yield* Ref.updateAndGet(received, (bytes) => bytes + chunk.length)) / total) * 100,
          )
          if ((yield* Ref.getAndSet(reported, percent)) !== percent) {
            yield* options.onProgress({ _tag: 'Downloading', fraction: percent / 100 })
          }
        }),
      ),
      Stream.run(fs.sink(zip)),
    )
    return hash.digest('hex')
  }).pipe(Effect.mapError(failed(`Could not download ${asset}`)))

  yield* options.onProgress({ _tag: 'Verifying' })
  if (digest !== expected) return yield* fail(`${asset} does not match the release manifest`)
  const extracted = path.join(download, 'app')
  yield* check(run('ditto', ['-x', '-k', zip, extracted]), `Could not unpack ${asset}`)
  const staged = path.join(extracted, 'pier.app')
  yield* check(run('codesign', ['--verify', '--deep', '--strict', staged]), 'pier.app is not intact')
  const signature = yield* run('codesign', ['-dv', '--verbose=2', staged]).pipe(
    Effect.mapError(failed('Could not read the signature of pier.app')),
  )
  if (!signature.stderr.includes(`TeamIdentifier=${TEAM_ID}`)) {
    return yield* fail('pier.app is not signed by pier')
  }
  yield* check(run('spctl', ['--assess', '--type', 'execute', staged]), 'pier.app is not notarized')

  yield* options.onProgress({ _tag: 'Installing' })
  const previous = path.join(download, 'previous.app')
  yield* Effect.gen(function* () {
    yield* fs.makeDirectory(path.dirname(options.app), { recursive: true })
    // The running app keeps the files it opened, so moving it aside and the new one in is safe while it runs.
    if (yield* fs.exists(options.app)) yield* fs.rename(options.app, previous)
    yield* fs.rename(staged, options.app)
    yield* fs.remove(download, { recursive: true })
  }).pipe(Effect.mapError(failed(`Could not install pier.app to ${options.app}`)))
})
