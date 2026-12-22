// The pier server's tools, which the host serves over MCP and the pi extension registers in every pier session. Both
// sides read them from here, so a tool's name, description and input are the same in pi and on the server.
import type { BridgeTool } from '@pier/protocol'
import { View } from '@pier/protocol'
import { Schema } from 'effect'
import { TriggersFile } from '../workflows/definitions.ts'

/** In pier's home: where the pier server listens and the key that mints session tokens. Readable only by the user. */
export const BRIDGE_FILE = 'bridge.json'
export const BridgeFile = Schema.Struct({ url: Schema.String, key: Schema.String })
export type BridgeFile = typeof BridgeFile.Type

/**
 * `_meta` key of a call that needs the user: the server answers it with the call's id and what to ask about, and the
 * client calls again with the user's decision under the same key.
 */
export const APPROVAL_META = 'pier/approval'
export const ApprovalRequest = Schema.Struct({ call: Schema.String, subject: Schema.String })
export type ApprovalRequest = typeof ApprovalRequest.Type
export const ApprovalAnswer = Schema.Struct({ call: Schema.String, decision: Schema.Literals(['approved', 'denied']) })
export type ApprovalAnswer = typeof ApprovalAnswer.Type

/** `_meta` key with the id of pi's tool call; a child thread's row sits under the call that started it. */
export const CALL_META = 'pier/call'

const ThreadRef = Schema.String.annotate({ description: 'A thread id, as thread.list or agent.spawn return it.' })
const Count = (maximum: number, description: string) =>
  Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum })).annotate({ description }))

const TriggerEntry = TriggersFile.fields.triggers.value

export const inputs = {
  'thread.list': Schema.Struct({
    query: Schema.optionalKey(Schema.String.annotate({ description: 'Words the title contains.' })),
    limit: Count(50, 'How many threads to return, newest first; 20 when left out.'),
  }),
  'thread.read': Schema.Struct({
    thread: ThreadRef,
    turns: Count(20, 'How many of the latest turns to return; 3 when left out.'),
  }),
  'thread.continue': Schema.Struct({
    thread: ThreadRef,
    message: Schema.NonEmptyString.annotate({
      description: 'What to send. A thread that is working gets it once its run ends.',
    }),
  }),
  'agent.spawn': Schema.Struct({
    prompt: Schema.NonEmptyString.annotate({
      description: 'The task, with everything the child needs: it does not see this thread.',
    }),
    name: Schema.optionalKey(
      Schema.String.annotate({ description: 'A short name for the child, such as "bisect", shown in its row.' }),
    ),
    agent: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "An agent defined in .pi/agents of the project or in the agents folder of pi: its instructions become the child's system prompt, and its model and tools apply.",
      }),
    ),
    model: Schema.optionalKey(
      Schema.String.annotate({
        description: "`provider/id` of the model to run the child on; by default the agent's, or this thread's.",
      }),
    ),
    worktree: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: 'Run the child in a git worktree of its own, so its edits stay apart until the user applies them.',
      }),
    ),
  }),
  'agent.wait': Schema.Struct({
    thread: ThreadRef,
    seconds: Count(240, 'How long to wait at most; 120 when left out. Call again while the child still works.'),
  }),
  'agent.steer': Schema.Struct({
    thread: ThreadRef,
    message: Schema.NonEmptyString.annotate({ description: 'What to tell the child while it works.' }),
  }),
  'trigger.list': Schema.Struct({
    all: Schema.optionalKey(
      Schema.Boolean.annotate({ description: 'List the triggers of every project, not only this one.' }),
    ),
  }),
  'trigger.create': TriggerEntry,
  notify: Schema.Struct({
    message: Schema.NonEmptyString,
    title: Schema.optionalKey(Schema.String.annotate({ description: 'The bold first line; "pier" when left out.' })),
  }),
  show: View,
}

export type ToolName = keyof typeof inputs

export type ToolInfo = {
  readonly name: ToolName
  readonly group: string
  readonly description: string
  readonly readOnly: boolean
}

/** The groups the Settings · MCP table lists; a group's exposure is the exposure of each of its tools. */
export const GROUPS: readonly BridgeTool[] = [
  { name: 'thread', description: 'Read threads and continue them', exposure: 'codemode', asks: [] },
  { name: 'agent', description: 'Start, wait for and steer child threads', exposure: 'direct', asks: [] },
  { name: 'trigger', description: 'List and create triggers', exposure: 'codemode', asks: ['trigger.create'] },
  { name: 'notify', description: 'Send a macOS notification', exposure: 'codemode', asks: [] },
  { name: 'view', description: 'Show views in the thread', exposure: 'direct', asks: [] },
]

export const TOOLS: readonly ToolInfo[] = [
  {
    name: 'thread.list',
    group: 'thread',
    description: "The user's pier threads, newest first: id, title, status, folder and when each last changed.",
    readOnly: true,
  },
  {
    name: 'thread.read',
    group: 'thread',
    description: 'The latest turns of a thread: each prompt, the answer and how the turn ended.',
    readOnly: true,
  },
  {
    name: 'thread.continue',
    group: 'thread',
    description: 'Sends a message to another thread, which runs it as its next prompt.',
    readOnly: false,
  },
  {
    name: 'agent.spawn',
    group: 'agent',
    description:
      'Starts a child thread in this folder that works on its own, and returns its id. Use agent.wait for its answer and agent.steer to redirect it. Two children of a thread run at a time; the others wait for a slot.',
    readOnly: false,
  },
  {
    name: 'agent.wait',
    group: 'agent',
    description: 'Waits until a child thread ends its run or needs the user, and returns its answer and how it ended.',
    readOnly: true,
  },
  {
    name: 'agent.steer',
    group: 'agent',
    description: 'Tells a child thread something while it works; it reads the message before its next step.',
    readOnly: false,
  },
  {
    name: 'trigger.list',
    group: 'trigger',
    description: "This project's triggers: what starts each one and the prompt or workflow it runs.",
    readOnly: true,
  },
  {
    name: 'trigger.create',
    group: 'trigger',
    description:
      'Adds a trigger to .pi/triggers.json of this project after the user approves it. `on` is one of {cron, timezone?}, {git: "push"}, {webhook: name}, {file: glob}, {event: "settled"} or {command: name}; give `prompt` to start a thread or `workflow` (a file name in .pi/workflows, without .ts) to run a workflow.',
    readOnly: false,
  },
  { name: 'notify', group: 'notify', description: 'Shows a macOS notification to the user.', readOnly: false },
  {
    name: 'show',
    group: 'view',
    description:
      'Shows the user a view made of blocks: steps, a matrix of states, changed files, bars, a list, a table, stats or Markdown text. Use it when a picture of the work reads faster than prose, and show it again with the same id as the work moves on. A titled view can be opened in the Preview tab and saved as an app.',
    readOnly: true,
  },
]

export function groupOf(tool: ToolInfo): BridgeTool | null {
  return GROUPS.find((group) => group.name === tool.group) ?? null
}

/** The tool's input as JSON Schema, for `tools/list` and for pi's validation of the model's arguments. */
export function inputSchemaOf(name: ToolName): Readonly<Record<string, unknown>> {
  const document = Schema.toJsonSchemaDocument(inputs[name])
  return Object.keys(document.definitions).length === 0
    ? document.schema
    : { ...document.schema, $defs: document.definitions }
}

/** The name pi registers the tool under: `agent.spawn` is `pier_agent_spawn`. */
export function piToolName(name: ToolName): string {
  return `pier_${name.replaceAll('.', '_')}`
}
