import { NodeServices } from '@effect/platform-node'
import { assert, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Result } from 'effect'
import { decodeTriggersFile, triggersOf, WORKFLOWS_DIR } from './definitions.ts'
import { EXAMPLE_TRIGGERS, EXAMPLE_WORKFLOW, EXAMPLE_WORKFLOW_NAME, guideText } from './guide.ts'
import { describeWorkflow } from './process.ts'

it('the example triggers of the guide load, one of them starting the example workflow', () => {
  const decoded = decodeTriggersFile(EXAMPLE_TRIGGERS)
  if (Result.isFailure(decoded)) throw new Error(decoded.failure.message)
  const { triggers, problems } = triggersOf('/p', decoded.success, new Set([EXAMPLE_WORKFLOW_NAME]), 'UTC')
  assert.deepStrictEqual(problems, [])
  assert.deepStrictEqual(
    triggers.map((trigger) => [trigger.source._tag, trigger.action._tag]),
    [
      ['Command', 'Workflow'],
      ['Cron', 'Prompt'],
    ],
  )
})

it.effect('the example workflow of the guide loads in the runner with the steps and budget it declares', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const project = yield* fs.makeTempDirectoryScoped()
    const file = path.join(project, WORKFLOWS_DIR, `${EXAMPLE_WORKFLOW_NAME}.ts`)
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* fs.writeFileString(file, EXAMPLE_WORKFLOW)
    const described = yield* describeWorkflow(file, project)
    assert.deepStrictEqual(described, {
      exports: {
        steps: [{ title: 'Collect' }, { title: 'Draft', threads: true }, { ask: 'Add the notes to CHANGELOG.md?' }],
        budget: { minutes: 15 },
      },
      error: null,
    })
  }).pipe(Effect.provide(NodeServices.layer)),
)

it('the guide names the files to write by their full path in the thread folder', () => {
  const text = guideText('trigger', '/Users/me/notes')
  assert.include(text, '`/Users/me/notes/.pi/triggers.json`')
  assert.include(text, '`/Users/me/notes/.pi/workflows/<name>.ts`')
})
