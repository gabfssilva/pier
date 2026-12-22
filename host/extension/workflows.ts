import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { ThreadGuide } from '@pier/protocol'
import { Option, Schema } from 'effect'
import { GUIDE_ENTRY, GUIDE_FLAG, GUIDE_SECTION, GuideData, guideText } from '../src/workflows/guide.ts'
import { COMMANDS_FILE, CommandList } from '../src/workflows/wire.ts'

/**
 * The slash commands of pier's command triggers: typed in a thread, they ask the host to run the trigger in the
 * thread's folder. The list is read when pi starts, so a thread picks up new commands with its next pi process.
 * Threads started to create a workflow or a trigger also get the guide to writing them.
 */
export function registerWorkflows(pi: ExtensionAPI) {
  registerGuide(pi)
  const home = process.env.PIER_HOME ?? join(homedir(), '.pier')
  const commands = Option.getOrElse(decodeCommands(readOrEmpty(join(home, COMMANDS_FILE))), () => [])
  for (const { name, description } of commands) {
    pi.registerCommand(name, {
      description,
      handler: async (args, ctx) => {
        const host = decodeHost(readOrEmpty(join(home, 'host.json')))
        if (Option.isNone(host)) return ctx.ui.notify('pier: the host is not running', 'error')
        const response = await fetch(`${host.value.url}/workflows/command`, {
          method: 'POST',
          headers: { authorization: `Bearer ${host.value.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            command: name,
            args: args.trim(),
            cwd: ctx.cwd,
            threadId: ctx.sessionManager.getSessionId(),
          }),
        }).catch(() => null)
        const result = response === null ? 'unreachable' : await response.text()
        switch (result) {
          case 'started':
            return ctx.ui.notify(`pier: ${description}`, 'info')
          case 'paused':
            return ctx.ui.notify(`pier: /${name} is paused in Triggers`, 'warning')
          case 'unknown':
            return ctx.ui.notify(`pier: /${name} is no longer a trigger`, 'warning')
          default:
            return ctx.ui.notify(`pier: could not reach the host to run /${name}`, 'error')
        }
      },
    })
  }
}

/** A thread started from the Workflows or Triggers page carries the guide to writing them in its system prompt. */
function registerGuide(pi: ExtensionAPI) {
  pi.registerFlag(GUIDE_FLAG, { type: 'string', description: 'What the thread creates: workflow or trigger' })
  let guide: ThreadGuide | null = null

  pi.on('session_start', (_event, ctx) => {
    const stored = ctx.sessionManager
      .getBranch()
      .flatMap((entry) =>
        entry.type === 'custom' && entry.customType === GUIDE_ENTRY ? Option.toArray(decodeGuideData(entry.data)) : [],
      )
      .at(-1)
    const flag = Option.getOrNull(decodeGuide(pi.getFlag(GUIDE_FLAG)))
    if (stored === undefined && flag !== null) pi.appendEntry(GUIDE_ENTRY, { guide: flag } satisfies GuideData)
    guide = stored?.guide ?? flag
  })

  pi.on('before_agent_start', (event, ctx) => {
    if (guide !== null) event.systemPromptOptions.sections[GUIDE_SECTION] = guideText(guide, ctx.cwd)
  })
}

function readOrEmpty(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

const decodeGuide = Schema.decodeUnknownOption(ThreadGuide)
const decodeGuideData = Schema.decodeUnknownOption(GuideData)
const decodeCommands = Schema.decodeUnknownOption(Schema.fromJsonString(CommandList))
const decodeHost = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ url: Schema.String, token: Schema.String })),
)
