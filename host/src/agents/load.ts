import { Effect, FileSystem, Path } from 'effect'
import { Git } from '../Git.ts'
import { HostPaths } from '../HostPaths.ts'
import { Projects } from '../Projects.ts'
import { projectOf } from '../sidebar.ts'
import type { AgentDefinition } from './definitions.ts'
import { parseAgent } from './definitions.ts'

/**
 * The agents a thread in `cwd` can start: the project's `.pi/agents` when pi loads the project's `.pi`, then pi's own
 * agents folder. A project agent shadows a global one of the same name.
 */
export const loadAgents = Effect.fnUntraced(function* (cwd: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const paths = yield* HostPaths
  const trust = yield* (yield* Projects).trustOf(projectOf(cwd, yield* (yield* Git).layout(cwd)))
  const folders = [
    ...(trust === 'trusted' || trust === 'not-needed' ? [path.join(cwd, '.pi', 'agents')] : []),
    path.join(paths.agentDir, 'agents'),
  ]
  const found = yield* Effect.forEach(folders, (folder) =>
    fs.readDirectory(folder).pipe(
      Effect.orElseSucceed((): readonly string[] => []),
      Effect.flatMap((names) =>
        Effect.forEach(names.filter((name) => name.endsWith('.md')).toSorted(), (name) =>
          fs.readFileString(path.join(folder, name)).pipe(
            Effect.map((text): readonly AgentDefinition[] => [parseAgent(path.basename(name, '.md'), text)]),
            Effect.orElseSucceed((): readonly AgentDefinition[] => []),
          ),
        ),
      ),
    ),
  )
  const all = found.flat(2)
  return all.filter((agent, index) => all.findIndex((other) => other.name === agent.name) === index)
})
