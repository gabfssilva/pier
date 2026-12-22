import { homedir } from 'node:os'
import type { Folder } from '@pier/protocol'
import { SettingsError } from '@pier/protocol'
import { Context, Effect, FileSystem, Layer, Option, Path, Schedule, Schema } from 'effect'
import { HostPaths } from './HostPaths.ts'
import { decodePiSettings } from './Models.ts'
import { PierState } from './State.ts'

export type Trust = Folder['trust']

/** Project folders: adding them, and pi's project trust for them, read and written in pi's own `trust.json`. */
export class Projects extends Context.Service<
  Projects,
  {
    /** The folder's real path, once it is one of pier's projects. */
    add(path: string): Effect.Effect<string, SettingsError>
    trustOf(path: string): Effect.Effect<Trust>
    setTrust(path: string, trusted: boolean): Effect.Effect<void, SettingsError>
  }
>()('pier/Projects') {
  static readonly layer = Layer.effect(
    Projects,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const state = yield* PierState
      const { agentDir } = yield* HostPaths
      const trustFile = path.join(agentDir, 'trust.json')
      const lockDir = `${trustFile}.lock`

      const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false))

      const add = Effect.fn('Projects.add')(function* (folder: string) {
        const real = yield* fs
          .realPath(folder)
          .pipe(Effect.mapError(() => new SettingsError({ message: `${folder} does not exist` })))
        const info = yield* fs
          .stat(real)
          .pipe(Effect.mapError((cause) => new SettingsError({ message: cause.message })))
        if (info.type !== 'Directory') return yield* new SettingsError({ message: `${folder} is not a folder` })
        yield* state.addProjects([real])
        return real
      })

      const decisions = fs
        .readFileString(trustFile)
        .pipe(
          Effect.option,
          Effect.map(Option.flatMap(decodeTrustFile)),
          Effect.map(Option.getOrElse((): TrustFile => ({}))),
        )

      // pi asks for trust only when the folder has resources that trust protects.
      const needsTrust = Effect.fnUntraced(function* (folder: string) {
        const own = yield* Effect.forEach(
          PROTECTED.map((name) => path.join(folder, '.pi', name)),
          exists,
        )
        if (own.some((found) => found)) return true
        const skipped = path.join(homedir(), '.agents', 'skills')
        const ancestors = ancestorsOf(folder).map((dir) => path.join(dir, '.agents', 'skills'))
        const shared = yield* Effect.forEach(
          ancestors.filter((dir) => dir !== skipped),
          exists,
        )
        return shared.some((found) => found)
      })

      const trustOf = Effect.fn('Projects.trustOf')(function* (folder: string) {
        const real = yield* fs.realPath(folder).pipe(Effect.orElseSucceed(() => folder))
        if (!(yield* needsTrust(real))) return 'not-needed'
        const saved = decide(real, yield* decisions)
        if (saved !== null) return saved ? 'trusted' : 'declined'
        const settings = yield* fs
          .readFileString(path.join(agentDir, 'settings.json'))
          .pipe(Effect.option, Effect.map(Option.flatMap(decodePiSettings)))
        const fallback = Option.match(settings, {
          onNone: () => undefined,
          onSome: (value) => value.defaultProjectTrust,
        })
        return fallback === 'always' ? 'trusted' : fallback === 'never' ? 'declined' : 'ask'
      })

      // pi takes the same lock directory around its own writes.
      const lock = Effect.acquireRelease(
        fs.makeDirectory(lockDir).pipe(
          Effect.retry({ schedule: Schedule.spaced('100 millis'), times: 50 }),
          Effect.mapError(() => new SettingsError({ message: `${trustFile} is locked` })),
        ),
        () => fs.remove(lockDir).pipe(Effect.ignore),
      )

      const setTrust = Effect.fn('Projects.setTrust')(function* (folder: string, trusted: boolean) {
        const real = yield* fs
          .realPath(folder)
          .pipe(Effect.mapError(() => new SettingsError({ message: `${folder} does not exist` })))
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* lock
            const current = yield* decisions
            const next = Object.fromEntries(
              Object.entries({ ...current, [real]: trusted }).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
            )
            yield* fs.writeFileString(`${trustFile}.pier-tmp`, `${JSON.stringify(next, null, 2)}\n`)
            yield* fs.rename(`${trustFile}.pier-tmp`, trustFile)
          }),
        ).pipe(
          Effect.mapError((error) =>
            error instanceof SettingsError
              ? error
              : new SettingsError({ message: `Could not write ${trustFile}: ${error.message}` }),
          ),
        )
      })

      return Projects.of({ add, trustOf, setTrust })
    }),
  )
}

/** The closest saved decision for `folder` or one of its parents; null when none applies. */
export function decide(folder: string, decisions: TrustFile): boolean | null {
  const decided = ancestorsOf(folder).find((dir) => typeof decisions[dir] === 'boolean')
  return decided === undefined ? null : (decisions[decided] ?? null)
}

/** `folder`, then each parent up to the root. */
export function ancestorsOf(folder: string): readonly string[] {
  const parts = folder.split('/').filter((part) => part !== '')
  return parts.map((_, index) => `/${parts.slice(0, parts.length - index).join('/')}`).concat('/')
}

const PROTECTED = [
  'settings.json',
  'mcp.json',
  'extensions',
  'skills',
  'prompts',
  'themes',
  'SYSTEM.md',
  'APPEND_SYSTEM.md',
  // pi doesn't load these, but pier's host runs them, so they need the same trust.
  'workflows',
  'triggers.json',
] as const

const TrustFile = Schema.Record(Schema.String, Schema.NullOr(Schema.Boolean))
type TrustFile = typeof TrustFile.Type
const decodeTrustFile = Schema.decodeUnknownOption(Schema.fromJsonString(TrustFile))
