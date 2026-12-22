import type { McpExposure, McpServer, NamedValue, ToolExposure } from '@pier/protocol'
import { Effect, Schedule, Stream } from 'effect'
import { HostClient } from './HostClient.ts'

/** Settings · MCP: the pier server, the servers pi uses and the latest calls, kept current by the host. */
export const mcpAtom = HostClient.runtime.atom(
  Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchMcp', undefined)))).pipe(
    Stream.retry(Schedule.spaced('1 second')),
  ),
)

export const mcpCommand = {
  save: HostClient.mutation('SaveServer'),
  remove: HostClient.mutation('RemoveServer'),
  setExposure: HostClient.mutation('SetServerExposure'),
  setToolExposure: HostClient.mutation('SetToolExposure'),
  check: HostClient.mutation('CheckServers'),
  signIn: HostClient.mutation('SignInServer'),
}

export const EXPOSURES: readonly McpExposure[] = ['direct', 'codemode', 'deferred']
export const TOOL_EXPOSURES: readonly ToolExposure[] = ['direct', 'codemode', 'deferred', 'hidden']

export const EXPOSURE_LABELS = {
  direct: 'Direct',
  codemode: 'Codemode',
  deferred: 'Deferred',
  hidden: 'Hidden',
} as const satisfies Record<ToolExposure, string>

/** What the server row says next to the name: its tool count, or why there is none. */
export function toolsText(server: McpServer, checking: boolean): string {
  const check = server.check
  if (check === null) return checking ? 'Checking…' : 'Not checked'
  switch (check.state) {
    case 'connected':
      return `${check.tools.length} ${check.tools.length === 1 ? 'tool' : 'tools'}`
    case 'needs-auth':
      return 'Needs sign-in'
    case 'failed':
      return 'Failed'
    case 'disabled':
      return 'Off'
    default:
      return checking ? 'Checking…' : 'Not connected'
  }
}

/** A command line split into words the way a shell would, with quotes and backslashes. */
export function splitCommand(line: string): readonly string[] {
  const words: string[] = []
  let word = ''
  let started = false
  let quote: '"' | "'" | null = null
  for (let index = 0; index < line.length; index += 1) {
    const char = line.charAt(index)
    if (quote === "'") {
      if (char === "'") quote = null
      else word += char
    } else if (
      char === '\\' &&
      index + 1 < line.length &&
      (quote === null || '"\\$`'.includes(line.charAt(index + 1)))
    ) {
      index += 1
      word += line.charAt(index)
      started = true
    } else if (quote === '"') {
      if (char === '"') quote = null
      else word += char
    } else if (char === '"' || char === "'") {
      quote = char
      started = true
    } else if (/\s/.test(char)) {
      if (started) words.push(word)
      word = ''
      started = false
    } else {
      word += char
      started = true
    }
  }
  if (started) words.push(word)
  return words
}

/** The words as one line that `splitCommand` reads back, quoting the ones a shell would split or expand. */
export function joinCommand(words: readonly string[]): string {
  return words.map((word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`)).join(' ')
}

/** `NAME=value` lines for environment variables, `Name: value` lines for headers; blank lines are skipped. */
export function parsePairs(text: string, separator: '=' | ':'): readonly NamedValue[] {
  return text.split('\n').flatMap((line) => {
    const at = line.indexOf(separator)
    const name = (at < 0 ? line : line.slice(0, at)).trim()
    return name === '' ? [] : [{ name, value: at < 0 ? '' : line.slice(at + 1).trim() }]
  })
}

export function formatPairs(pairs: readonly NamedValue[], separator: '=' | ':'): string {
  return pairs.map((pair) => `${pair.name}${separator === '=' ? '=' : ': '}${pair.value}`).join('\n')
}

/** A call's time as the Recent calls list shows it: 38ms, 4.2s, 41s, 2m 5s. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}
