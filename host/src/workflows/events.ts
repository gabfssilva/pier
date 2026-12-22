import { createHmac, timingSafeEqual } from 'node:crypto'
import type { RunOrigin } from '@pier/protocol'
import type { WorkflowEvent } from './wire.ts'

/** Where pier looks for pushes; it installs no git hooks. */
export const GIT_WATCHING = '.git/refs/remotes'

/** The webhook path, which carries the trigger's secret. */
export function hookPath(secret: string, name: string): string {
  return `/hooks/${secret}/${name}`
}

/** How a run's first node shows the event that started it. */
export function originOf(event: WorkflowEvent, hook: string | null, glob: string | null): RunOrigin {
  switch (event._tag) {
    case 'Manual':
      return { title: 'Run now', detail: null, source: null, by: 'you' }
    case 'Cron':
      return { title: 'Schedule', detail: null, source: null, by: 'Schedule' }
    case 'Git':
      return {
        title: 'Branch pushed',
        detail: event.branch,
        source: `Watching \`${GIT_WATCHING}\``,
        by: 'Branch pushed',
      }
    case 'Webhook':
      return { title: 'Webhook', detail: event.name, source: hook === null ? null : `\`POST ${hook}\``, by: 'Webhook' }
    case 'File':
      return {
        title: 'File changed',
        detail: event.path,
        source: glob === null ? null : `\`${glob}\``,
        by: 'File changed',
      }
    case 'Settled':
      return { title: 'Thread settled', detail: event.title, source: null, by: 'Thread settled' }
    case 'Command':
      return {
        title: `/${event.name}`,
        detail: event.args === '' ? null : event.args,
        source: null,
        by: `/${event.name}`,
      }
  }
}

const PAYLOAD_LIMIT = 20_000

/** A trigger's prompt with what its event says, so the thread knows which branch, file or payload it is about. */
export function promptFor(text: string, event: WorkflowEvent): string {
  switch (event._tag) {
    case 'Manual':
    case 'Cron':
      return text
    case 'Git':
      return `${text}\n\nBranch pushed: ${event.branch} to ${event.remote} (${event.sha.slice(0, 12)})`
    case 'Webhook': {
      const payload = typeof event.body === 'string' ? event.body : JSON.stringify(event.body, null, 2)
      const shown =
        payload.length > PAYLOAD_LIMIT
          ? `${payload.slice(0, PAYLOAD_LIMIT)}\n… (${payload.length} characters)`
          : payload
      return `${text}\n\nWebhook ${event.name} payload:\n\n\`\`\`\n${shown}\n\`\`\``
    }
    case 'File':
      return `${text}\n\nChanged file: ${event.path}`
    case 'Settled':
      return `${text}\n\nThread settled (${event.status}): ${event.title}`
    case 'Command':
      return event.args === '' ? text : `${text}\n\n${event.args}`
  }
}

/** A remote-tracking ref that moved: a push when its reflog says `update by push`, a fetch otherwise. */
export type Push = { readonly ref: string; readonly branch: string; readonly remote: string; readonly sha: string }

/** The reflog message git writes when `git push` moves a remote-tracking ref. */
export const PUSH_REFLOG = 'update by push'

/** The remote-tracking refs that moved between two listings of `refs/remotes`, by ref name. */
export function remoteRefsMoved(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): readonly Push[] {
  return [...after].flatMap(([ref, sha]) => {
    const match = /^refs\/remotes\/([^/]+)\/(.+)$/.exec(ref)
    if (match === null || before.get(ref) === sha) return []
    const [, remote = '', branch = ''] = match
    return branch === 'HEAD' ? [] : [{ ref, branch, remote, sha }]
  })
}

/** `git for-each-ref --format='%(refname) %(objectname)'` output, by ref name. */
export function parseRefs(output: string): ReadonlyMap<string, string> {
  return new Map(
    output
      .split('\n')
      .map((line) => line.trim().split(' '))
      .flatMap(([ref, sha]) => (ref === undefined || sha === undefined || ref === '' ? [] : [[ref, sha] as const])),
  )
}

/** Whether `X-Hub-Signature-256` signs `body` with `secret`; null when the request carries no signature. */
export function signatureValid(secret: string, body: Uint8Array, header: string | undefined): boolean | null {
  if (header === undefined) return null
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`)
  const given = Buffer.from(header)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/** Request headers a workflow may read; credentials stay out of the run. */
export function forwardedHeaders(headers: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).flatMap(([name, value]) =>
      value === undefined || ['authorization', 'cookie', 'x-hub-signature-256', 'x-hub-signature'].includes(name)
        ? []
        : [[name, value]],
    ),
  )
}

/** Whether `path` is `folder` or inside it. */
export function within(folder: string, path: string): boolean {
  return path === folder || path.startsWith(`${folder}/`)
}

/**
 * What a prompt run went past, as `Stopped at its budget: …` names it; null while it is within its budget. `stops` are
 * the stop reasons of its responses so far: at its last turn, a response that called tools would get another.
 */
export function promptOverBudget(
  budget: { readonly turns: number | null; readonly tokens: number | null },
  stops: readonly string[],
  tokens: number,
): string | null {
  if (budget.turns !== null && stops.length >= budget.turns && stops.at(-1) === 'toolUse')
    return `${budget.turns} turns`
  if (budget.tokens !== null && tokens >= budget.tokens) return `${budget.tokens.toLocaleString('en-US')} tokens`
  return null
}
