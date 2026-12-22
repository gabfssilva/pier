import { NodeServices } from '@effect/platform-node'
import { assert, it } from '@effect/vitest'
import { ConfigProvider, Effect, FileSystem, Layer, Path } from 'effect'
import { HostPaths } from './HostPaths.ts'
import { ancestorsOf, decide, Projects } from './Projects.ts'
import { PierState } from './State.ts'

it('the closest saved trust decision applies, and null is no decision', () => {
  const decisions = { '/w': true, '/w/api': false, '/w/web': null }
  assert.deepStrictEqual(
    [
      decide('/w/api/src', decisions),
      decide('/w/web', decisions),
      decide('/w/x', decisions),
      decide('/elsewhere', decisions),
    ],
    [false, true, true, null],
  )
})

it('ancestors run from the folder up to the root', () => {
  assert.deepStrictEqual(ancestorsOf('/a/b/c'), ['/a/b/c', '/a/b', '/a', '/'])
})

it.effect('a folder whose only pi resources are workflows or triggers asks for trust, since pier runs them', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped()
    yield* fs.makeDirectory(path.join(root, 'workflows', '.pi', 'workflows'), { recursive: true })
    yield* fs.makeDirectory(path.join(root, 'triggers', '.pi'), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'triggers', '.pi', 'triggers.json'), '{"triggers":[]}')
    yield* fs.makeDirectory(path.join(root, 'plain'))
    const config = ConfigProvider.layer(
      ConfigProvider.fromUnknown({ PIER_HOME: path.join(root, 'home'), PI_CODING_AGENT_DIR: path.join(root, 'agent') }),
    )
    const trust = yield* Effect.gen(function* () {
      const projects = yield* Projects
      return yield* Effect.forEach(['workflows', 'triggers', 'plain'], (name) =>
        projects.trustOf(path.join(root, name)),
      )
    }).pipe(
      Effect.provide(
        Projects.layer.pipe(Layer.provide(PierState.layer), Layer.provide(HostPaths.layer), Layer.provide(config)),
      ),
    )
    assert.deepStrictEqual(trust, ['ask', 'ask', 'not-needed'])
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
