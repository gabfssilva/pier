import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { HostPaths } from '../HostPaths.ts'

/** The fields of the pier package's `package.json` the host reads. */
export const PackageManifest = Schema.Struct({ name: Schema.String, version: Schema.String })

/** The pier version the host runs: the version of the pi package it was launched from. */
export const pierVersion = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { packageDir } = yield* HostPaths
  const text = yield* fs.readFileString(path.join(packageDir, 'package.json')).pipe(Effect.option)
  return text.pipe(
    Option.flatMap(Schema.decodeUnknownOption(Schema.fromJsonString(PackageManifest))),
    Option.map((manifest) => manifest.version),
    Option.getOrElse(() => '0.0.0'),
  )
})
