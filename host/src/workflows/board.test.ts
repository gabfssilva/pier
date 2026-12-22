import type { Workspace } from '@pier/protocol'
import { WorkflowId, WorkflowRunId } from '@pier/protocol'
import { Result } from 'effect'
import { assert, it } from 'vitest'
import { buildBoard } from './board.ts'
import { decodeTriggersFile, triggersOf } from './definitions.ts'
import type { StoreData, TriggerState } from './Store.ts'

const app: Workspace = { path: '/app', name: 'app', color: 'coral' }
const notes: Workspace = { path: '/notes', name: 'notes', color: 'teal' }
const workspaces = new Map([app, notes].map((workspace) => [workspace.path, workspace]))

const workflow = (workspace: Workspace, name: string) => ({
  id: WorkflowId.make(`${workspace.path}/.pi/workflows/${name}.ts`),
  name,
  project: workspace.path,
  exports: {},
  error: null,
})

const run = (of: ReturnType<typeof workflow>, startedAt: number) => ({
  id: WorkflowRunId.make(`${of.name}-${startedAt}`),
  workflowId: of.id,
  workflow: of.name,
  number: 1,
  workspace: workspaces.get(of.project) ?? app,
  cwd: of.project,
  origin: { title: 'Run now', detail: null, source: null, by: 'you' },
  status: 'done' as const,
  startedAt,
  endedAt: startedAt + 1,
  summary: null,
  error: null,
  failedAt: null,
  usage: { tokens: 0, cost: 0 },
  budget: { minutes: null, tokens: null, turns: null },
  steps: [],
})

const state: TriggerState = {
  enabled: true,
  missedRuns: null,
  loopGuard: null,
  secret: 's',
  since: 0,
  runs: [],
  signed: null,
  changed: null,
}

it('lists the workflow that ran last first, then the ones that never ran by project', () => {
  const review = workflow(app, 'review')
  const release = workflow(app, 'release')
  const digest = workflow(notes, 'digest')
  const lint = workflow(app, 'lint')
  const data: StoreData = { aliveAt: null, triggers: {}, runs: [run(release, 20), run(review, 10)] }
  const board = buildBoard(
    {
      workflows: new Map([digest, lint, review, release].map((definition) => [definition.id, definition])),
      triggers: [],
      problems: [],
      workspaces,
    },
    data,
    'UTC',
    0,
  )
  assert.deepStrictEqual(
    board.workflows.map((entry) => entry.name),
    ['release', 'review', 'lint', 'digest'],
  )
})

it('lists triggers by kind, and schedules by the time of day they first run', () => {
  const decoded = decodeTriggersFile(
    JSON.stringify({
      triggers: [
        { name: 'Review command', on: { command: '/review' }, prompt: 'Review' },
        { name: 'On push', on: { git: 'push' }, prompt: 'Review' },
        { name: 'Weekly', on: { cron: '0 9 * * 1' }, prompt: 'Week' },
        { name: 'Hourly', on: { cron: '15 * * * *' }, prompt: 'Hour' },
        { name: 'Daily', on: { cron: '30 7 * * *' }, prompt: 'Day' },
      ],
    }),
  )
  if (Result.isFailure(decoded)) throw new Error(decoded.failure.message)
  const { triggers } = triggersOf(app.path, decoded.success, new Set(), 'UTC')
  const board = buildBoard(
    { workflows: new Map(), triggers, problems: [], workspaces },
    { aliveAt: null, triggers: Object.fromEntries(triggers.map((trigger) => [trigger.id, state])), runs: [] },
    'UTC',
    0,
  )
  assert.deepStrictEqual(
    board.triggers.map((trigger) => trigger.name),
    ['Hourly', 'Daily', 'Weekly', 'On push', 'Review command'],
  )
})
