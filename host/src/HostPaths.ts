import { homedir } from 'node:os'
import { Config, Context, Effect, FileSystem, Layer, Option, Path } from 'effect'

/** Where pier and pi keep their files, and the programs the host runs. */
export class HostPaths extends Context.Service<
  HostPaths,
  {
    /** pier's own folder: `PIER_HOME`, or `~/.pier`. */
    readonly home: string
    /** pi's agent folder: `PI_CODING_AGENT_DIR`, or `~/.pi/agent`. */
    readonly agentDir: string
    /** pi's session files: `PI_CODING_AGENT_SESSION_DIR`, or `sessions` in the agent folder. */
    readonly sessionsDir: string
    /** The pi executable: `PIER_PI`, pi's own install, or `pi` from the PATH. */
    readonly pi: string
    /** The pier extension every pi process loads: `PIER_EXTENSION`, which the pi package sets, or the repo's source. */
    readonly extension: string
    /** The pier pi package the host runs from: `PIER_PACKAGE_DIR`, which its launcher sets, or the repo's. */
    readonly packageDir: string
    /** The SSH client config remotes come from: `PIER_SSH_CONFIG`, or null for ssh's own. */
    readonly sshConfig: string | null
  }
>()('pier/HostPaths') {
  static readonly layer = Layer.effect(
    HostPaths,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const installed = path.join(homedir(), '.pi', 'agent', 'bin', 'pi')
      // `bun run` puts node_modules/.bin first on the PATH, where the pi package the extension's types come from has
      // its own `pi`; the user's install is preferred over it.
      const fallback = (yield* fs.exists(installed).pipe(Effect.orElseSucceed(() => false))) ? installed : 'pi'
      const config = yield* Config.all({
        home: Config.String('PIER_HOME').pipe(Config.withDefault(path.join(homedir(), '.pier'))),
        agentDir: Config.String('PI_CODING_AGENT_DIR').pipe(Config.withDefault(path.join(homedir(), '.pi', 'agent'))),
        sessionsDir: Config.option(Config.String('PI_CODING_AGENT_SESSION_DIR')),
        pi: Config.String('PIER_PI').pipe(Config.withDefault(fallback)),
        extension: Config.String('PIER_EXTENSION').pipe(
          Config.withDefault(new URL('../extension/pier.ts', import.meta.url).pathname),
        ),
        packageDir: Config.String('PIER_PACKAGE_DIR').pipe(
          Config.withDefault(new URL('../../pi-package', import.meta.url).pathname),
        ),
        sshConfig: Config.option(Config.String('PIER_SSH_CONFIG')),
      })
      return HostPaths.of({
        home: config.home,
        agentDir: config.agentDir,
        sessionsDir: Option.getOrElse(config.sessionsDir, () => path.join(config.agentDir, 'sessions')),
        pi: config.pi,
        extension: config.extension,
        packageDir: config.packageDir,
        sshConfig: Option.getOrNull(config.sshConfig),
      })
    }),
  )
}
