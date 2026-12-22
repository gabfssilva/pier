// Child threads. A thread starts them with pier's agent tools (`pier_agent_spawn`, `pier_agent_wait`); the host starts
// the child's pi with its link in `--pier-agent`. The child records the link in its session and runs with its agent's
// instructions in the system prompt and only the agent's built-in tools.
import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { getAgentDir } from '@earendil-works/pi-coding-agent'
import { Option } from 'effect'
import type { AgentDefinition } from '../src/agents/definitions.ts'
import { agentsSection, BUILTIN_TOOLS, parseAgent } from '../src/agents/definitions.ts'
import type { AgentLink } from '../src/agents/link.ts'
import { AGENT_ENTRY, AGENT_FLAG, AGENT_SECTION, decodeAgentFlag, decodeAgentLink } from '../src/agents/link.ts'
import { piToolName, TOOLS } from '../src/mcp/tools.ts'

const AGENT_TOOLS: readonly string[] = TOOLS.filter((tool) => tool.group === 'agent').map((tool) =>
  piToolName(tool.name),
)

export function registerAgents(pi: ExtensionAPI) {
  pi.registerFlag(AGENT_FLAG, { type: 'string', description: 'The link pier gives a child thread to its parent' })
  let link: AgentLink | null = null

  pi.on('session_start', (_event, ctx) => {
    const stored = ctx.sessionManager
      .getBranch()
      .flatMap((entry) =>
        entry.type === 'custom' && entry.customType === AGENT_ENTRY ? Option.toArray(decodeAgentLink(entry.data)) : [],
      )
      .at(-1)
    const flag = Option.getOrNull(decodeAgentFlag(pi.getFlag(AGENT_FLAG)))
    if (stored === undefined && flag !== null) pi.appendEntry(AGENT_ENTRY, flag)
    link = stored ?? flag
    if (link === null) return
    // A child starts no children of its own, and an agent with a tool list keeps only those of pi's built-ins.
    const allowed = link.tools
    pi.setActiveTools(
      pi
        .getActiveTools()
        .filter(
          (name) =>
            !AGENT_TOOLS.includes(name) &&
            (allowed === null || !BUILTIN_TOOLS.includes(name) || allowed.includes(name)),
        ),
    )
  })

  pi.on('before_agent_start', (event, ctx) => {
    const sections = event.systemPromptOptions.sections
    if (link === null) sections.agents = agentsSection(definitions(ctx))
    else if (link.instructions !== '') sections[AGENT_SECTION] = link.instructions
  })
}

/** The agents in pi's agents folder, and in the project's `.pi/agents` when pi loads the project's `.pi`. */
function definitions(ctx: ExtensionContext): readonly AgentDefinition[] {
  const folders = [...(ctx.isProjectTrusted() ? [join(ctx.cwd, '.pi', 'agents')] : []), join(getAgentDir(), 'agents')]
  const all = folders.flatMap((folder) =>
    listOrEmpty(folder)
      .filter((name) => name.endsWith('.md'))
      .toSorted()
      .map((name) => parseAgent(basename(name, '.md'), readOrEmpty(join(folder, name)))),
  )
  return all.filter((agent, index) => all.findIndex((other) => other.name === agent.name) === index)
}

function listOrEmpty(folder: string): readonly string[] {
  try {
    return readdirSync(folder)
  } catch {
    return []
  }
}

function readOrEmpty(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}
