// Agent files, as pi's `.pi/agents` and Claude Code write them, and what a child thread takes from one. Shared by the host
// and the pier extension, so nothing here reads files.
import { Result } from 'effect'
import { piToolName } from '../mcp/tools.ts'
import { parseModel } from '../workflows/definitions.ts'
import type { Spawn } from './link.ts'

export type AgentDefinition = {
  readonly name: string
  readonly description: string
  /** As the file gives it: `provider/id`, or a name pi does not resolve, such as Claude Code's `sonnet` or `inherit`. */
  readonly model: string | null
  /** The pi built-in tools the agent may use; null for all of them. */
  readonly tools: readonly string[] | null
  readonly instructions: string
}

/** What `agent.spawn` asks for; null where the call left it out. */
export type AgentRequest = {
  readonly prompt: string
  readonly name: string | null
  readonly agent: string | null
  readonly model: string | null
  readonly worktree: boolean
}

/** An agent file: optional `---` front matter with `name`, `description`, `model` and `tools`, then the instructions. */
export function parseAgent(fileName: string, text: string): AgentDefinition {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  const fields = new Map(
    (match?.[1] ?? '').split(/\r?\n/).flatMap((line) => {
      const pair = /^([A-Za-z_-]+):\s*(.*?)\s*$/.exec(line)
      return pair?.[1] === undefined || pair[2] === undefined ? [] : [[pair[1], pair[2].replace(/^["']|["']$/g, '')]]
    }),
  )
  const model = fields.get('model') ?? ''
  const tools = fields.get('tools') ?? ''
  return {
    name: fields.get('name') || fileName,
    description: fields.get('description') ?? '',
    model: model === '' ? null : model,
    tools: tools === '' ? null : piTools(tools.split(',')),
    instructions: (match === null ? text : (match[2] ?? '')).trim(),
  }
}

/** pi's names for the built-in tools an agent file lists; Claude Code's names map to pi's, and the rest are dropped. */
export function piTools(names: readonly string[]): readonly string[] {
  const mapped = names.flatMap((name) => {
    const tool = TOOL_NAMES[name.trim().toLowerCase()]
    return tool === undefined ? [] : [tool]
  })
  return [...new Set(mapped)]
}

/** pi's built-in tools, which an agent's `tools` narrows. */
export const BUILTIN_TOOLS: readonly string[] = ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls']

const TOOL_NAMES: Readonly<Record<string, string>> = {
  read: 'read',
  bash: 'bash',
  edit: 'edit',
  multiedit: 'edit',
  notebookedit: 'edit',
  write: 'write',
  grep: 'grep',
  glob: 'find',
  find: 'find',
  ls: 'ls',
}

/** The system prompt section that tells a thread which agents it can start. */
export function agentsSection(definitions: readonly AgentDefinition[]): string {
  return [
    `${piToolName('agent.spawn')} starts a child thread for a self-contained task and ${piToolName('agent.wait')} returns its answer. Children run two at a time; start several before waiting on them, or from one codemode script, to work in parallel.`,
    ...(definitions.length === 0
      ? []
      : [
          `Agents you can name in ${piToolName('agent.spawn')}:`,
          ...definitions.map((agent) => `- ${agent.name}${agent.description === '' ? '' : `: ${agent.description}`}`),
        ]),
  ].join('\n')
}

/** The child an `agent.spawn` call asks for, or why it cannot start. */
export function spawnOf(input: {
  readonly parent: string
  readonly call: string | null
  readonly request: AgentRequest
  readonly definitions: readonly AgentDefinition[]
}): Result.Result<Spawn, string> {
  const { request, definitions } = input
  const prompt = request.prompt.trim()
  if (prompt === '') return Result.fail('Give the child a prompt.')
  const agent = request.agent === null ? null : (definitions.find((item) => item.name === request.agent) ?? null)
  if (request.agent !== null && agent === null) {
    return Result.fail(
      definitions.length === 0
        ? `No agent is named ${request.agent}: no agents are defined.`
        : `No agent is named ${request.agent}. Agents: ${definitions.map((item) => item.name).join(', ')}.`,
    )
  }
  const model = request.model === null ? null : parseModel(request.model)
  if (request.model !== null && model === null) return Result.fail(`${request.model} is not a provider/id model.`)
  // A model the agent file names that pi cannot resolve, such as Claude Code's `sonnet`, runs on the parent's.
  const agentModel = agent === null || agent.model === null ? null : parseModel(agent.model)
  return Result.succeed({
    link: {
      parent: input.parent,
      call: input.call,
      name: request.name?.trim() || agent?.name || nameOf(prompt),
      instructions: agent?.instructions ?? '',
      tools: agent?.tools ?? null,
    },
    prompt,
    model: model ?? agentModel,
    worktree: request.worktree,
  })
}

/** A name from the prompt: its first words, short enough for a row. */
function nameOf(prompt: string): string {
  const line = prompt.split('\n')[0] ?? ''
  return line.length > 40 ? `${line.slice(0, 39).trimEnd()}…` : line
}
