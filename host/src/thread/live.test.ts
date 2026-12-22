import type { Step } from '@pier/protocol'
import { diffViews, ThreadId } from '@pier/protocol'
import { assert, it } from 'vitest'
import { CHECKPOINT_ENTRY, PERMISSION_ENTRY, SETTINGS_ENTRY, TITLE_TOOL } from '../pi/pier.ts'
import { NO_USAGE } from '../pi/session.ts'
import type { AssistantMessage, PiRecord, ViewEntry } from '../pi/wire.ts'
import type { CatalogModel, LiveThread, ViewContext } from './live.ts'
import {
  applyRecord,
  fromHistory,
  piExited,
  removeAsk,
  stableView,
  statusOf,
  viewOf,
  withEntryIds,
  withStats,
} from './live.ts'

const id = ThreadId.make('s1')

function assistant(
  content: AssistantMessage['content'],
  timestamp: number,
  stopReason = 'stop',
  extra: Partial<AssistantMessage> = {},
): AssistantMessage {
  return { role: 'assistant', content, provider: 'p', model: 'm1', stopReason, durationMs: 1000, timestamp, ...extra }
}

function usage(input: number, output: number, cost: number): NonNullable<AssistantMessage['usage']> {
  return { input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output, cost: { total: cost } }
}

function load(entries: readonly ViewEntry[]): LiveThread {
  return fromHistory(id, '/repo', { entries, usage: NO_USAGE })
}

function fold(thread: LiveThread, records: readonly PiRecord[], now: number): LiveThread {
  return records.reduce((current, record) => applyRecord(current, record, now), thread)
}

const CATALOG: Readonly<Record<string, CatalogModel>> = {
  'p/m1': { name: 'Model One', levels: ['off', 'low', 'high'], contextWindow: 1000, virtual: false },
  'pier/auto': { name: 'auto', levels: [], contextWindow: 0, virtual: true },
}

const context: ViewContext = {
  project: '/repo',
  projectName: 'repo',
  color: 'coral',
  branch: 'main',
  worktree: false,
  parent: null,
  pinned: false,
  snoozedUntil: null,
  settled: false,
  trust: 'not-needed',
  codemodeDefault: false,
  catalog: (ref) => CATALOG[`${ref.provider}/${ref.id}`] ?? null,
}

const history: readonly ViewEntry[] = [
  { type: 'message', id: 'u1', message: { role: 'user', content: 'Why is CI slow?', timestamp: 0 } },
  {
    type: 'message',
    id: 'a1',
    message: assistant(
      [
        { type: 'thinking', thinking: 'Look at the workflow.' },
        { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'git log -5\nmore' } },
      ],
      1000,
      'toolUse',
    ),
  },
  {
    type: 'message',
    id: 'r1',
    message: {
      role: 'toolResult',
      toolCallId: 'c1',
      toolName: 'bash',
      content: [{ type: 'text', text: 'a41c9e2' }],
      isError: false,
      timestamp: 3500,
    },
  },
  {
    type: 'message',
    id: 'a2',
    message: assistant([{ type: 'text', text: 'a41c9e2 introduced it.' }], 4000, 'stop', {
      usage: usage(200, 50, 0.01),
      thinkingLevel: 'high',
    }),
  },
  { type: 'session_info', id: 'n1', name: 'CI speed' },
]

function tools(steps: readonly Step[] | undefined): readonly Extract<Step, { _tag: 'Tool' }>[] {
  return (steps ?? []).flatMap((step) => (step._tag === 'Tool' ? [step] : []))
}

it('history becomes one turn with the thought, the tool call and the answer', () => {
  const thread = load(history)
  const [turn] = thread.turns
  assert.strictEqual(thread.turns.length, 1)
  assert.deepStrictEqual(
    turn?.steps.map((step) => step._tag),
    ['Thought', 'Tool'],
  )
  const [tool] = tools(turn?.steps)
  assert.deepStrictEqual(tool && [tool.summary, tool.status, tool.startedAt, tool.durationMs, tool.output], [
    'git log -5',
    'done',
    2000,
    1500,
    'a41c9e2',
  ])
  assert.strictEqual(turn?.entryId, 'u1')
  assert.strictEqual(turn?.answer, 'a41c9e2 introduced it.')
  assert.strictEqual(turn?.status, 'done')
  assert.strictEqual(turn?.durationMs, 5000)
  assert.strictEqual(viewOf(thread, context).meta.title, 'CI speed')
})

it('the call that titles the thread stays out of the timeline and its title names the thread', () => {
  const thread = load([
    { type: 'message', id: 'u1', message: { role: 'user', content: 'Why is CI slow?', timestamp: 0 } },
    {
      type: 'message',
      id: 'a1',
      message: assistant(
        [
          { type: 'toolCall', id: 't1', name: TITLE_TOOL, arguments: { title: 'Why CI got slower' } },
          { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'git log -5' } },
        ],
        1000,
        'toolUse',
      ),
    },
    { type: 'session_info', id: 'n1', name: 'Why CI got slower' },
    {
      type: 'message',
      id: 'r1',
      message: {
        role: 'toolResult',
        toolCallId: 't1',
        toolName: TITLE_TOOL,
        content: [{ type: 'text', text: 'Titled.' }],
        isError: false,
        timestamp: 2000,
      },
    },
    {
      type: 'message',
      id: 'r2',
      message: {
        role: 'toolResult',
        toolCallId: 'c1',
        toolName: 'bash',
        content: [{ type: 'text', text: 'a41c9e2' }],
        isError: false,
        timestamp: 3500,
      },
    },
    { type: 'message', id: 'a2', message: assistant([{ type: 'text', text: 'a41c9e2 introduced it.' }], 4000) },
  ])
  const [turn] = thread.turns
  assert.deepStrictEqual(
    turn?.steps.map((step) => (step._tag === 'Tool' ? step.name : step._tag)),
    ['bash'],
  )
  assert.strictEqual(turn?.answer, 'a41c9e2 introduced it.')
  assert.strictEqual(viewOf(thread, context).meta.title, 'Why CI got slower')
})

it('a response that only titles the thread leaves no step, while it streams or after', () => {
  const streaming = fold(
    load([]),
    [
      { type: 'agent_start' },
      { type: 'message_start', message: { role: 'user', content: 'Hello', timestamp: 0 } },
      { type: 'message_start', message: assistant([], 1) },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0, id: 't1', toolName: TITLE_TOOL },
      },
    ],
    5,
  )
  assert.deepStrictEqual(streaming.turns.at(-1)?.steps, [])

  const answered = fold(
    streaming,
    [
      {
        type: 'message_end',
        message: assistant(
          [{ type: 'toolCall', id: 't1', name: TITLE_TOOL, arguments: { title: 'Greeting' } }],
          1,
          'toolUse',
        ),
      },
      {
        type: 'message_end',
        message: {
          role: 'toolResult',
          toolCallId: 't1',
          toolName: TITLE_TOOL,
          content: [{ type: 'text', text: 'Titled.' }],
          isError: false,
          timestamp: 6,
        },
      },
      { type: 'message_end', message: assistant([{ type: 'text', text: 'Hi.' }], 7) },
      { type: 'agent_settled', aborted: false },
    ],
    8,
  )
  assert.deepStrictEqual(answered.turns.at(-1)?.steps, [])
  assert.strictEqual(answered.turns.at(-1)?.answer, 'Hi.')
})

it('the model pill shows the selection, its levels, and the context the latest response used', () => {
  const meta = viewOf(
    fromHistory(id, '/repo', { entries: history, usage: { input: 200, output: 50, cost: 0.01 } }),
    context,
  ).meta
  assert.deepStrictEqual(meta.model, {
    selected: { ref: { provider: 'p', id: 'm1' }, name: 'Model One' },
    level: null,
    levels: ['off', 'low', 'high'],
    routed: null,
  })
  assert.deepStrictEqual(meta.usage, { input: 200, output: 50, cost: 0.01, contextPercent: 25 })
})

it('under a router the pill names the model that answered and offers no levels', () => {
  const thread = load([
    { type: 'model_change', id: 'm0', provider: 'pier', modelId: 'auto' },
    { type: 'thinking_level_change', id: 'l0', thinkingLevel: 'medium' },
    ...history,
  ])
  assert.deepStrictEqual(viewOf(thread, context).meta.model, {
    selected: { ref: { provider: 'pier', id: 'auto' }, name: 'auto' },
    level: 'medium',
    levels: [],
    routed: { name: 'Model One', level: 'high' },
  })
})

it('pier entries in the session become permission and checkpoint steps and restore the settings', () => {
  const thread = load([
    { type: 'message', id: 'u1', message: { role: 'user', content: 'Fix it', timestamp: 0 } },
    {
      type: 'message',
      id: 'a1',
      message: assistant(
        [
          {
            type: 'toolCall',
            id: 'c1',
            name: 'edit',
            arguments: { path: 'src/a.ts', edits: [{ oldText: 'a', newText: 'b\nc' }] },
          },
        ],
        10,
        'toolUse',
      ),
    },
    {
      type: 'custom',
      id: 'p1',
      customType: PERMISSION_ENTRY,
      data: { decision: 'thread', subjects: ['src/a.ts'], at: 12 },
    },
    {
      type: 'message',
      id: 'r1',
      message: {
        role: 'toolResult',
        toolCallId: 'c1',
        toolName: 'edit',
        content: [{ type: 'text', text: 'ok' }],
        details: { patch: '--- a\n+++ b\n-a\n+b\n+c\n' },
        isError: false,
        timestamp: 20,
      },
    },
    { type: 'message', id: 'a2', message: assistant([{ type: 'text', text: 'Done.' }], 30) },
    {
      type: 'custom',
      id: 'k1',
      customType: CHECKPOINT_ENTRY,
      data: { ref: 'refs/pier/checkpoints/s1/1', files: 2, paths: ['/repo/src/a.ts', '/repo/new.txt'] },
    },
    { type: 'custom', id: 's1', customType: SETTINGS_ENTRY, data: { permission: 'auto', codemode: 'on' } },
  ])
  const steps = thread.turns[0]?.steps ?? []
  assert.deepStrictEqual(
    steps.map((step) => step._tag),
    ['Permission', 'Tool', 'Checkpoint'],
  )
  assert.deepStrictEqual(steps[0], { _tag: 'Permission', id: 'p1', decision: 'thread', subjects: ['src/a.ts'], at: 12 })
  assert.deepStrictEqual(tools(steps)[0]?.edit, { path: 'src/a.ts', added: 2, removed: 1 })
  assert.deepStrictEqual(steps[2], { _tag: 'Checkpoint', id: 'refs/pier/checkpoints/s1/1', files: 2 })
  assert.deepStrictEqual([...thread.touched].toSorted(), ['/repo/new.txt', '/repo/src/a.ts'])
  const meta = viewOf(thread, context).meta
  assert.deepStrictEqual([meta.permission, meta.codemode], ['auto', { setting: 'on', effective: true }])
})

it('a prompt lists its images with host URLs and the files pier attached', () => {
  const thread = load([
    {
      type: 'message',
      id: 'u1',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'Look\n\nAttached files:\n- /home/me/.pier/attachments/x/report.pdf' },
          { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
        ],
        timestamp: 0,
      },
    },
  ])
  const turn = thread.turns[0]
  assert.strictEqual(turn?.prompt, 'Look')
  assert.deepStrictEqual(
    turn?.attachments.map((file) => [file.name, file.mimeType, file.url?.replace(/[0-9a-f]{32}$/, 'KEY') ?? null]),
    [
      ['image-1.png', 'image/png', '/attachments/s1/KEY'],
      ['report.pdf', 'application/pdf', null],
    ],
  )
})

it('a streamed answer grows while the run works and settles with a duration', () => {
  const working = fold(
    load([]),
    [
      { type: 'agent_start' },
      { type: 'message_start', message: { role: 'user', content: 'Hi', timestamp: 10 } },
      { type: 'message_start', message: assistant([], 20) },
      { type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex: 0 } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hel' } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'lo' } },
    ],
    50,
  )
  assert.strictEqual(working.turns.at(-1)?.answer, 'Hello')
  assert.strictEqual(working.turns.at(-1)?.status, 'working')
  assert.strictEqual(statusOf(working), 'working')

  const done = fold(
    working,
    [
      { type: 'message_end', message: assistant([{ type: 'text', text: 'Hello' }], 20) },
      { type: 'agent_settled', aborted: false },
    ],
    2010,
  )
  assert.strictEqual(done.turns.at(-1)?.status, 'done')
  assert.strictEqual(done.turns.at(-1)?.durationMs, 2000)
  assert.strictEqual(statusOf(done), 'done')
})

it('a thought streams without a duration until it ends', () => {
  const thinking = fold(
    load([]),
    [
      { type: 'agent_start' },
      { type: 'message_start', message: { role: 'user', content: 'Hi', timestamp: 0 } },
      { type: 'message_start', message: assistant([], 1) },
      { type: 'message_update', assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 } },
      { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'Hmm' } },
    ],
    100,
  )
  const [thought] = thinking.turns.at(-1)?.steps ?? []
  assert.deepStrictEqual(thought?._tag === 'Thought' && [thought.text, thought.streaming, thought.durationMs], [
    'Hmm',
    true,
    null,
  ])
  const thought2 = applyRecord(
    thinking,
    { type: 'message_update', assistantMessageEvent: { type: 'thinking_end', contentIndex: 0 } },
    700,
  ).turns.at(-1)?.steps[0]
  assert.deepStrictEqual(thought2?._tag === 'Thought' && [thought2.streaming, thought2.durationMs], [false, 600])
})

it('a tool call runs from its start event until its result arrives and takes the measured duration', () => {
  const running = fold(
    load([]),
    [
      { type: 'agent_start' },
      { type: 'message_start', message: { role: 'user', content: 'Test it', timestamp: 0 } },
      { type: 'message_start', message: assistant([], 1) },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0, id: 'c9', toolName: 'bash' },
      },
    ],
    5,
  )
  assert.strictEqual(tools(running.turns.at(-1)?.steps)[0]?.status, 'running')

  const started = fold(
    running,
    [
      {
        type: 'message_end',
        message: assistant(
          [{ type: 'toolCall', id: 'c9', name: 'bash', arguments: { command: 'bun test' } }],
          1,
          'toolUse',
        ),
      },
      { type: 'tool_execution_start', toolCallId: 'c9', toolName: 'bash' },
    ],
    7,
  )
  assert.deepStrictEqual(
    tools(started.turns.at(-1)?.steps).map((tool) => [tool.status, tool.startedAt]),
    [['running', 7]],
  )

  const finished = fold(
    started,
    [
      { type: 'tool_execution_end', toolCallId: 'c9', toolName: 'bash', isError: true, durationMs: 2100 },
      {
        type: 'message_end',
        message: {
          role: 'toolResult',
          toolCallId: 'c9',
          toolName: 'bash',
          content: [{ type: 'text', text: '1 failed' }],
          isError: true,
          timestamp: 9,
        },
      },
    ],
    9,
  )
  const [tool] = tools(finished.turns.at(-1)?.steps)
  assert.deepStrictEqual(tool && [tool.summary, tool.status, tool.durationMs, tool.output], [
    'bun test',
    'failed',
    2100,
    '1 failed',
  ])
})

it('a codemode script lists the calls it makes in order, with the state of each', () => {
  const code = '// @options {}\nconst files = await tools.ls({ path: "." })'
  const thread = fold(
    load([]),
    [
      { type: 'agent_start' },
      { type: 'message_start', message: { role: 'user', content: 'List', timestamp: 0 } },
      {
        type: 'message_end',
        message: assistant([{ type: 'toolCall', id: 'cm', name: 'codemode', arguments: { code } }], 1, 'toolUse'),
      },
      { type: 'tool_execution_start', toolCallId: 'cm', toolName: 'codemode' },
      { type: 'tool_execution_start', toolCallId: 'n1', toolName: 'ls', parentToolCallId: 'cm' },
      { type: 'tool_execution_end', toolCallId: 'n1', toolName: 'ls', isError: false, parentToolCallId: 'cm' },
      { type: 'tool_execution_start', toolCallId: 'n2', toolName: 'read', parentToolCallId: 'cm' },
    ],
    3,
  )
  assert.deepStrictEqual(tools(thread.turns.at(-1)?.steps)[0]?.script, {
    code,
    writing: false,
    calls: [
      { id: 'n1', name: 'ls', status: 'done' },
      { id: 'n2', name: 'read', status: 'running' },
    ],
    returnedBytes: null,
  })
  const exited = piExited(thread, 4, 'Killed: 9')
  assert.deepStrictEqual(
    tools(exited.turns.at(-1)?.steps)[0]?.script?.calls.map((call) => call.status),
    ['done', 'failed'],
  )
})

it('a codemode script shows while pi writes it', () => {
  const thread = fold(
    load([]),
    [
      { type: 'agent_start' },
      { type: 'message_start', message: { role: 'user', content: 'Count', timestamp: 0 } },
      { type: 'message_start', message: assistant([], 1, 'toolUse') },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0, id: 'cm', toolName: 'codemode' },
      },
      {
        type: 'message_update',
        assistantMessageEvent: {
          type: 'toolcall_delta',
          contentIndex: 0,
          delta: '{"code": "const a = 1\\nawait tools.ba',
        },
      },
    ],
    2,
  )
  const step = tools(thread.turns.at(-1)?.steps)[0]
  assert.deepStrictEqual(step?.script, {
    code: 'const a = 1\nawait tools.ba',
    writing: true,
    calls: [],
    returnedBytes: null,
  })
  assert.strictEqual(step?.status, 'running')
})

it('pi retrying a response shows one row that counts down, then says how it ended', () => {
  const failed = { ...assistant([], 1, 'error'), provider: 'openrouter', errorMessage: '429 Too Many Requests' }
  const waiting = fold(
    load([]),
    [
      { type: 'agent_start' },
      { type: 'message_start', message: { role: 'user', content: 'Go', timestamp: 0 } },
      { type: 'message_end', message: failed },
      { type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: '429 Too Many Requests' },
      { type: 'message_end', message: failed },
      { type: 'auto_retry_start', attempt: 2, maxAttempts: 3, delayMs: 4000, errorMessage: '429 Too Many Requests' },
    ],
    100,
  )
  const retries = (waiting.turns.at(-1)?.steps ?? []).filter((step) => step._tag === 'Retry')
  assert.deepStrictEqual(
    retries.map((step) => [step.provider, step.attempt, step.maxAttempts, step.at, step.state]),
    [['openrouter', 2, 3, 4100, 'waiting']],
  )
  const answered = applyRecord(waiting, { type: 'auto_retry_end', success: true, attempt: 2 }, 5000)
  assert.deepStrictEqual(
    (answered.turns.at(-1)?.steps ?? []).flatMap((step) => (step._tag === 'Retry' ? [step.state] : [])),
    ['answered'],
  )
})

it('a user message that arrives after a tool result in a run is a steer', () => {
  const thread = fold(
    load([]),
    [
      { type: 'agent_start' },
      { type: 'message_start', message: { role: 'user', content: 'Go', timestamp: 0 } },
      {
        type: 'message_end',
        message: assistant([{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'ls' } }], 1, 'toolUse'),
      },
      {
        type: 'message_end',
        message: { role: 'toolResult', toolCallId: 'c1', toolName: 'bash', content: [], isError: false, timestamp: 2 },
      },
      { type: 'message_start', message: { role: 'user', content: 'Use pnpm', timestamp: 3 } },
    ],
    3,
  )
  assert.deepStrictEqual(
    thread.turns.map((turn) => [turn.prompt, turn.steered]),
    [
      ['Go', false],
      ['Use pnpm', true],
    ],
  )
})

it('an Ask first dialog becomes a permission ask and the extension status sets the modes', () => {
  const thread = fold(
    load(history),
    [
      {
        type: 'extension_ui_request',
        id: 's',
        method: 'setStatus',
        statusKey: 'pier',
        statusText: '{"permission":"ask","codemode":{"setting":"default","effective":true}}',
      },
      {
        type: 'extension_ui_request',
        id: 'q1',
        method: 'select',
        title: 'pier:permission {"title":"Run 1 command","subjects":["rm -rf build"],"batch":false}',
        options: ['once', 'thread', 'deny'],
      },
    ],
    0,
  )
  const meta = viewOf(thread, context).meta
  assert.deepStrictEqual(meta.asks, [
    { _tag: 'Permission', id: 'q1', title: 'Run 1 command', subjects: ['rm -rf build'], batch: false },
  ])
  assert.deepStrictEqual(meta.codemode, { setting: 'default', effective: true })
  assert.strictEqual(statusOf(thread), 'needs-you')
  assert.strictEqual(statusOf(removeAsk(thread, 'q1')), 'done')
})

it('a local model that loads shows its progress until it loaded, and the run ending clears it', () => {
  const loading = (text: string | undefined): PiRecord => ({
    type: 'extension_ui_request',
    id: 'l',
    method: 'setStatus',
    statusKey: 'pier-loading',
    ...(text === undefined ? {} : { statusText: text }),
  })
  const started = fold(
    load(history),
    [{ type: 'agent_start' }, loading('{"model":"Laguna","percent":35,"loadedInMs":null}')],
    0,
  )
  assert.deepStrictEqual(viewOf(started, context).meta.loading, { model: 'Laguna', percent: 35, loadedInMs: null })
  const loaded = applyRecord(started, loading('{"model":"Laguna","percent":100,"loadedInMs":8000}'), 0)
  assert.deepStrictEqual(viewOf(loaded, context).meta.loading, { model: 'Laguna', percent: 100, loadedInMs: 8000 })
  assert.strictEqual(
    viewOf(applyRecord(loaded, { type: 'agent_settled', aborted: false }, 0), context).meta.loading,
    null,
  )
  assert.strictEqual(viewOf(applyRecord(started, loading(undefined), 0), context).meta.loading, null)
})

it('an extension dialog makes the thread need the user until it is answered', () => {
  const asked = applyRecord(
    load(history),
    { type: 'extension_ui_request', id: 'q1', method: 'select', title: 'Allow?', options: ['Allow', 'Block'] },
    0,
  )
  const [ask] = asked.asks
  assert.deepStrictEqual(ask?._tag === 'Dialog' && ask.options, ['Allow', 'Block'])
  assert.strictEqual(statusOf(removeAsk(asked, 'q1')), 'done')
})

it('a failed provider call fails the turn with its message', () => {
  const thread = load([
    { type: 'message', id: 'u1', message: { role: 'user', content: 'Go', timestamp: 0 } },
    { type: 'message', id: 'a1', message: assistant([], 1, 'error', { errorMessage: '529 overloaded' }) },
  ])
  assert.strictEqual(thread.turns[0]?.status, 'failed')
  assert.strictEqual(thread.turns[0]?.error, '529 overloaded')
  assert.strictEqual(statusOf(thread), 'failed')
})

it('after a run the session stats replace the usage and live turns get their entry ids', () => {
  const ran = fold(
    load(history),
    [
      { type: 'agent_start' },
      { type: 'message_start', message: { role: 'user', content: 'And now?', timestamp: 10 } },
      { type: 'message_end', message: assistant([{ type: 'text', text: 'Now.' }], 11) },
      { type: 'agent_settled', aborted: false },
    ],
    20,
  )
  assert.strictEqual(ran.turns[1]?.entryId, null)
  const refreshed = withEntryIds(withStats(ran, { input: 900, output: 90, cost: 0.5, contextPercent: 42 }), [
    'u1',
    'u2',
  ])
  assert.deepStrictEqual(
    refreshed.turns.map((turn) => turn.entryId),
    ['u1', 'u2'],
  )
  assert.deepStrictEqual(viewOf(refreshed, context).meta.usage, {
    input: 900,
    output: 90,
    cost: 0.5,
    contextPercent: 42,
  })
})

it('streaming into a new turn patches only that turn, and unchanged meta values keep their identity', () => {
  const before = load(history)
  const after = fold(
    before,
    [{ type: 'agent_start' }, { type: 'message_start', message: { role: 'user', content: 'And now?', timestamp: 10 } }],
    10,
  )
  const previous = viewOf(before, context)
  const next = stableView(previous, viewOf(after, context))
  assert.strictEqual(next.meta.model, previous.meta.model)
  assert.strictEqual(next.meta.usage, previous.meta.usage)
  assert.deepStrictEqual(
    diffViews(previous, next).map((patch) => (patch._tag === 'Turn' ? `Turn ${patch.index}` : patch._tag)),
    ['Meta', 'Turn 1'],
  )
})

it('when pi exits mid-run the thread stops working and the unfinished turn ends with what pi wrote', () => {
  const working = fold(
    load(history),
    [{ type: 'agent_start' }, { type: 'message_start', message: { role: 'user', content: 'And now?', timestamp: 10 } }],
    10,
  )
  const exited = piExited(working, 20, 'FATAL: out of memory')
  assert.strictEqual(exited.running, false)
  assert.strictEqual(statusOf(exited), 'failed')
  assert.strictEqual(exited.turns.at(-1)?.status, 'exited')
  assert.strictEqual(exited.turns.at(-1)?.error, 'FATAL: out of memory')
  assert.deepStrictEqual(exited.asks, [])
  // A retry in a new pi continues the same turn.
  const resumed = fold(exited, [{ type: 'agent_start' }, { type: 'message_start', message: assistant([], 30) }], 30)
  assert.strictEqual(resumed.turns.length, exited.turns.length)
  assert.strictEqual(resumed.turns.at(-1)?.status, 'working')
  assert.strictEqual(resumed.turns.at(-1)?.error, null)
})

it('a turn read from history stays open, so a retry after a restart continues it', () => {
  const thread = load(history)
  const resumed = fold(thread, [{ type: 'agent_start' }, { type: 'message_start', message: assistant([], 50) }], 50)
  assert.strictEqual(resumed.turns.length, thread.turns.length)
  assert.strictEqual(resumed.turns.at(-1)?.prompt, thread.turns.at(-1)?.prompt)
})
