// The pi side of pier, loaded with `-e` into every pi process the host starts. It lets the model title the thread, gates
// tools under Ask first, switches codemode, saves checkpoints of the working tree, and routes the `auto` model. It
// reports its state to the host with `ctx.ui.setStatus('pier', json)` and records what history needs as custom session
// entries.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { ExtensionAPI, ExtensionContext, ToolCallEvent } from '@earendil-works/pi-coding-agent'
import type { AutoCondition, CodemodeSetting, ModelLoad, PermissionDecision, PermissionMode } from '@pier/protocol'
import {
  CodemodeSetting as CodemodeSettingSchema,
  PermissionMode as PermissionModeSchema,
  ThinkingLevel as ThinkingLevelSchema,
} from '@pier/protocol'
import { Option, Schema } from 'effect'
import { Type } from 'typebox'
import type { LastRoute } from '../src/auto.ts'
import { AUTO_MODEL, decodeAutoConfig, defaultAutoConfig, LAST_ROUTE_FILE, originOf, routeAuto } from '../src/auto.ts'
import { loopbackAddress } from '../src/catalog.ts'
import type { Site, Subject } from '../src/pi/batch.ts'
import { covers, granted, grantKey, sitesOf, subjectOf, titleOf } from '../src/pi/batch.ts'
import {
  CHECKPOINT_ENTRY,
  CHECKPOINT_REF_PREFIX,
  type CheckpointData,
  LOADING_KEY,
  ORIGIN_ENTRY,
  OriginData,
  PERMISSION_ENTRY,
  PERMISSION_OPTIONS,
  PERMISSION_TITLE,
  PermissionData,
  RESTORE_FAILED,
  RETRY_COMMAND,
  RETRY_MESSAGE,
  SETTINGS_ENTRY,
  SettingsData,
  STATUS_KEY,
  TERMINAL_LOCKS,
  TerminalLocks,
  TITLE_TOOL,
} from '../src/pi/pier.ts'
import { registerAgents } from './agents.ts'
import { registerBridge } from './bridge.ts'
import { registerPreview } from './preview.ts'
import { registerViews } from './views.ts'
import { registerWorkflows } from './workflows.ts'

export default function pier(pi: ExtensionAPI) {
  registerAgents(pi)
  registerWorkflows(pi)
  registerPreview(pi)
  registerBridge(pi)
  registerViews(pi)
  registerLoading(pi)
  pi.registerFlag('pier-permission', { type: 'string', description: 'Starting permission mode: ask or auto' })
  pi.registerFlag('pier-codemode', { type: 'string', description: 'Starting codemode setting: default, on or off' })
  pi.registerFlag('pier-origin', { type: 'string', description: 'Who starts the runs: trigger, agent or the user' })
  pi.registerFlag('pier-terminal', { type: 'boolean', description: 'pier opened this session in a terminal' })

  let permission: PermissionMode = 'ask'
  let codemode: CodemodeSetting = 'default'
  let codemodeByDefault = false
  let origin: AutoCondition = 'otherwise'
  /** Grant keys allowed for the rest of the thread. */
  let grants: ReadonlySet<string> = new Set()
  /** Decisions already made for tool calls of the current assistant message, by call id. */
  let decisions: ReadonlyMap<string, boolean> = new Map()
  /** The calls each approved codemode script named, by the codemode call's id. */
  let batches: ReadonlyMap<string, readonly Site[]> = new Map()
  let checkpoints = 0
  /** The working tree when the current run started; undefined between runs, null outside git. */
  let baseline: string | null | undefined

  function report(ctx: ExtensionContext) {
    const effective = pi.getActiveTools().includes('codemode')
    ctx.ui.setStatus(STATUS_KEY, JSON.stringify({ permission, codemode: { setting: codemode, effective } }))
  }

  function applyCodemode() {
    const others = pi.getActiveTools().filter((name) => name !== 'codemode')
    const on = codemode === 'default' ? codemodeByDefault : codemode === 'on'
    pi.setActiveTools(on ? [...others, 'codemode'] : others)
  }

  function save() {
    pi.appendEntry(SETTINGS_ENTRY, { permission, codemode } satisfies SettingsData)
  }

  pi.on('session_start', (_event, ctx) => {
    codemodeByDefault = pi.getActiveTools().includes('codemode')
    const custom = ctx.sessionManager
      .getBranch()
      .flatMap((entry) => (entry.type === 'custom' ? [{ type: entry.customType, data: entry.data }] : []))
    const settings = custom.flatMap(({ type, data }) =>
      type === SETTINGS_ENTRY ? Option.toArray(decodeSettings(data)) : [],
    )
    const granted = custom.flatMap(({ type, data }) =>
      type === PERMISSION_ENTRY ? Option.toArray(decodePermission(data)) : [],
    )
    grants = new Set(
      granted
        .filter((entry) => entry.decision === 'thread')
        .flatMap((entry) => entry.keys ?? entry.subjects.map((subject) => `bash:${subject}`)),
    )
    if (pi.getFlag('pier-terminal') === true) {
      const id = ctx.sessionManager.getSessionId()
      void updateLocks((locks) => {
        const lock = locks[id]
        return lock === undefined ? locks : { ...locks, [id]: { ...lock, pid: process.pid } }
      })
    }
    checkpoints = ctx.sessionManager
      .getEntries()
      .filter((entry) => entry.type === 'custom' && entry.customType === CHECKPOINT_ENTRY).length

    const stored = custom.flatMap(({ type, data }) => (type === ORIGIN_ENTRY ? Option.toArray(decodeOrigin(data)) : []))
    origin = stored.at(-1)?.origin ?? originOf(pi.getFlag('pier-origin'))
    if (stored.length === 0 && origin !== 'otherwise') pi.appendEntry(ORIGIN_ENTRY, { origin } satisfies OriginData)

    const saved = settings.at(-1)
    if (saved !== undefined) {
      permission = saved.permission
      codemode = saved.codemode
    } else {
      const flagPermission = decodePermissionMode(pi.getFlag('pier-permission'))
      const flagCodemode = decodeCodemode(pi.getFlag('pier-codemode'))
      permission = Option.getOrElse(flagPermission, () => 'ask' as const)
      codemode = Option.getOrElse(flagCodemode, () => 'default' as const)
      if (Option.isSome(flagPermission) || Option.isSome(flagCodemode)) save()
    }
    applyCodemode()
    report(ctx)
  })

  pi.registerCommand('pier-permission', {
    description: 'Set the permission mode: ask or auto',
    handler: async (args, ctx) => {
      const mode = decodePermissionMode(args.trim())
      if (Option.isNone(mode)) return ctx.ui.notify(`pier: unknown permission mode ${args}`, 'error')
      permission = mode.value
      save()
      report(ctx)
    },
  })

  pi.registerCommand('pier-codemode', {
    description: 'Set codemode: default, on or off',
    handler: async (args, ctx) => {
      const setting = decodeCodemode(args.trim())
      if (Option.isNone(setting)) return ctx.ui.notify(`pier: unknown codemode setting ${args}`, 'error')
      codemode = setting.value
      applyCodemode()
      save()
      report(ctx)
    },
  })

  // A turn that failed or whose pi exited runs again; the model sees the request to go on, and the timeline does not.
  pi.registerCommand(RETRY_COMMAND, {
    description: 'Run the latest turn again from where it ended',
    handler: async () => {
      pi.sendMessage(
        { customType: RETRY_MESSAGE, content: 'Continue where you left off.', display: false },
        { triggerTurn: true },
      )
    },
  })

  // In a terminal pier opened, the session is read-only once pier takes it back.
  pi.on('input', async (_event, ctx) => {
    if (!(await heldByPier(ctx.sessionManager.getSessionId()))) return { action: 'continue' }
    ctx.ui.notify('pier took this session back. This terminal is read-only now.', 'warning')
    return { action: 'handled' }
  })

  pi.on('session_shutdown', async (_event, ctx) => {
    if (pi.getFlag('pier-terminal') !== true) return
    const id = ctx.sessionManager.getSessionId()
    await updateLocks((locks) =>
      locks[id]?.pid === process.pid ? Object.fromEntries(Object.entries(locks).filter(([key]) => key !== id)) : locks,
    )
  })

  async function heldByPier(id: string): Promise<boolean> {
    return pi.getFlag('pier-terminal') === true && (await readLocks())[id]?.holder === 'pier'
  }

  pi.registerCommand('pier-restore', {
    description: 'Restore the working tree to a pier checkpoint',
    handler: async (args, ctx) => {
      const ref = args.trim()
      try {
        await restore(ctx.cwd, ref)
        baseline = undefined
      } catch (error) {
        ctx.ui.notify(`${RESTORE_FAILED}${error instanceof Error ? error.message : String(error)}`, 'error')
      }
    },
  })

  // The model titles the thread itself, in a request it makes anyway; a title it or the user already gave stays.
  pi.registerTool({
    name: TITLE_TOOL,
    label: 'Title thread',
    description:
      'Give this thread the title pier shows for it: 2 to 6 words in the language of the user\'s message that name the task, such as "Why CI got slower". A thread that already has a title keeps it.',
    promptSnippet: 'Give this thread its title in pier',
    parameters: Type.Object({ title: Type.String({ pattern: '\\S', description: 'Sentence case, no final period' }) }),
    async execute(_toolCallId, { title }) {
      const current = pi.getSessionName()
      if (current !== undefined) {
        return {
          content: [{ type: 'text', text: `This thread already has the title "${current}".` }],
          details: undefined,
        }
      }
      pi.setSessionName(title.trim())
      return { content: [{ type: 'text', text: 'Titled.' }], details: undefined }
    },
  })

  pi.on('tool_call', async (event, ctx) => {
    if (await heldByPier(ctx.sessionManager.getSessionId())) {
      return { block: true, reason: 'pier took this session back; the terminal is read-only.' }
    }
    if (permission === 'auto') return
    // A script is not a gated call itself; what it names is, so it is asked about before it runs.
    if (event.toolName === 'codemode' && event.parentToolCallId === undefined) return await approveScript(event, ctx)
    if (granted(grants, event.toolName, event.input, ctx.cwd)) return
    const parent = event.parentToolCallId
    if (parent !== undefined) {
      // A call of an approved script that the script named is part of its batch; any other is asked about alone.
      const batch = batches.get(parent) ?? []
      if (batch.some((site) => covers(site, event.toolName, event.input))) return
      const subject = subjectOf(event.toolName, event.input, ctx.cwd)
      if (subject === null) return
      const allowed = await ask([{ id: event.toolCallId, ...subject }], false, ctx)
      return allowed ? undefined : { block: true, reason: 'The user denied this in pier.' }
    }
    const subject = subjectOf(event.toolName, event.input, ctx.cwd)
    if (subject === null) return
    const known = decisions.get(event.toolCallId)
    if (known !== undefined) return known ? undefined : { block: true, reason: 'The user denied this in pier.' }

    // Parallel calls of one message are asked about together; their own tool_call events find the decision.
    const message = ctx.sessionManager
      .getBranch()
      .flatMap((entry) => (entry.type === 'message' && entry.message.role === 'assistant' ? [entry.message] : []))
      .findLast((candidate) =>
        candidate.content.some((block) => block.type === 'toolCall' && block.id === event.toolCallId),
      )
    const siblings = (message?.content ?? []).flatMap((block) => {
      if (block.type !== 'toolCall' || decisions.has(block.id) || granted(grants, block.name, block.arguments, ctx.cwd))
        return []
      const found = subjectOf(block.name, block.arguments, ctx.cwd)
      return found === null ? [] : [{ id: block.id, ...found }]
    })
    const allowed = await ask(siblings.length > 0 ? siblings : [{ id: event.toolCallId, ...subject }], false, ctx)
    return allowed ? undefined : { block: true, reason: 'The user denied this in pier.' }
  })

  async function approveScript(event: ToolCallEvent, ctx: ExtensionContext) {
    const code = Option.match(decodeCode(event.input), { onNone: () => '', onSome: (value) => value.code })
    const { sites } = sitesOf(code)
    const pending = sites.filter((site) => !grants.has(grantKey(site, ctx.cwd)))
    // Nothing the script names needs approval; calls it builds at run time are asked about as they come.
    if (pending.length > 0) {
      const calls = pending.map((site) => ({
        id: event.toolCallId,
        key: grantKey(site, ctx.cwd),
        label: site.label,
        kind: site.kind,
      }))
      if (!(await ask(calls, true, ctx))) return { block: true, reason: 'The user denied this script in pier.' }
    }
    batches = new Map([...batches, [event.toolCallId, sites]])
    return undefined
  }

  /** Asks the user about `pending` calls at once; a dismissed dialog denies. */
  async function ask(
    pending: readonly (Subject & { readonly id: string })[],
    batch: boolean,
    ctx: ExtensionContext,
  ): Promise<boolean> {
    const subjects = pending.map((call) => call.label)
    const request = { title: titleOf(pending.map((call) => call.kind)), subjects, batch }
    const choice = await ctx.ui.select(`${PERMISSION_TITLE} ${JSON.stringify(request)}`, [
      PERMISSION_OPTIONS.once,
      PERMISSION_OPTIONS.thread,
      PERMISSION_OPTIONS.denied,
    ])
    const decision: PermissionDecision =
      choice === PERMISSION_OPTIONS.once ? 'once' : choice === PERMISSION_OPTIONS.thread ? 'thread' : 'denied'
    const keys = pending.map((call) => call.key)
    pi.appendEntry(PERMISSION_ENTRY, {
      decision,
      subjects,
      ...(decision === 'thread' ? { keys } : {}),
      at: Date.now(),
    } satisfies PermissionData)
    if (decision === 'thread') grants = new Set([...grants, ...keys])
    decisions = new Map([...decisions, ...pending.map((call) => [call.id, decision !== 'denied'] as const)])
    return decision !== 'denied'
  }

  pi.on('turn_start', () => {
    decisions = new Map()
    batches = new Map()
  })

  pi.on('before_agent_start', async (event, ctx) => {
    if (baseline === undefined) baseline = await snapshot(ctx.cwd)
    // A rule in the system prompt alone is easy for a small model to skip; the reminder sits next to the prompt, and
    // only while the thread has no title.
    if (event.messageType !== 'user' || pi.getSessionName() !== undefined) return
    return {
      message: {
        customType: TITLE_TOOL,
        content: `Before anything else, call ${TITLE_TOOL} with a title for this thread. Then continue with the request above. Do not mention the title.`,
        display: false,
      },
    }
  })

  pi.on('agent_settled', async (_event, ctx) => {
    const before = baseline
    baseline = undefined
    if (before === null || before === undefined) return
    const after = await snapshot(ctx.cwd)
    if (after === null || after === before) return
    const changed = await git(ctx.cwd, ['diff-tree', '-r', '-z', '--name-only', before, after])
    const root = (await git(ctx.cwd, ['rev-parse', '--show-toplevel'])).stdout.trim()
    const paths = changed.stdout
      .split('\0')
      .filter((line) => line !== '')
      .map((path) => join(root, path))
    const number = checkpoints + 1
    const commit = await git(ctx.cwd, ['commit-tree', after, '-m', `pier checkpoint ${number}`], PIER_AUTHOR)
    const ref = `${CHECKPOINT_REF_PREFIX}${ctx.sessionManager.getSessionId()}/${number}`
    await git(ctx.cwd, ['update-ref', ref, commit.stdout.trim()])
    checkpoints = number
    pi.appendEntry(CHECKPOINT_ENTRY, { ref, files: paths.length, paths } satisfies CheckpointData)
  })

  pi.registerVirtualModel({
    provider: AUTO_MODEL.provider,
    id: AUTO_MODEL.id,
    name: 'auto',
    // The thread's level reaches the router as `requestedLevel`; each rule then picks the level it sends.
    thinkingLevels: ThinkingLevelSchema.literals,
    async route(request, ctx) {
      // Tool follow-ups and retries stay on the model that handled the turn, which keeps the prompt cache.
      const sticky = request.failed ?? request.previous
      if (request.reason !== 'user' && sticky !== undefined) {
        return { model: sticky.model, thinkingLevel: sticky.thinkingLevel ?? 'medium' }
      }
      const settings = pi.getSettings()
      const fallback =
        settings.defaultProvider !== undefined &&
        settings.defaultModel !== undefined &&
        settings.defaultProvider !== AUTO_MODEL.provider
          ? { provider: settings.defaultProvider, id: settings.defaultModel }
          : null
      const home = process.env.PIER_HOME ?? join(homedir(), '.pier')
      const text = await readFile(join(home, 'auto.json'), 'utf8').catch(() => null)
      const config = Option.getOrElse(text === null ? Option.none() : decodeAutoConfig(text), () =>
        defaultAutoConfig(fallback, settings.defaultThinkingLevel ?? null),
      )
      const rule = routeAuto(config, origin)
      const model = rule === null ? undefined : ctx.modelRegistry.find(rule.model.provider, rule.model.id)
      if (rule === null || model === undefined) {
        throw new Error('pier auto: no rule picks an available model; check Settings · Models')
      }
      const decision: LastRoute = {
        sessionId: ctx.sessionManager.getSessionId(),
        condition: rule.condition,
        requestedLevel: Option.getOrNull(decodeLevel(request.thinkingLevel)),
        model: rule.model,
        level: rule.level,
        at: Date.now(),
      }
      // The host shows the latest decision in Settings; losing one to a failed write only leaves an older one there.
      const file = join(home, LAST_ROUTE_FILE)
      await mkdir(home, { recursive: true })
        .then(() => writeFile(`${file}.tmp`, JSON.stringify(decision)))
        .then(() => rename(`${file}.tmp`, file))
        .catch(() => undefined)
      return { model, thinkingLevel: rule.level }
    },
  })
}

/**
 * A local model the request names that its server has not loaded yet is loaded before it answers, which takes a while
 * for a large one. While it loads, the extension reports it under `LOADING_KEY`; the percent is the server's own
 * estimate from how long its earlier loads took per GB, as oMLX's admin page computes it.
 */
function registerLoading(pi: ExtensionAPI) {
  let watching: AbortController | null = null

  function stop(ctx: ExtensionContext) {
    if (watching === null) return
    watching.abort()
    watching = null
    ctx.ui.setStatus(LOADING_KEY, undefined)
  }

  async function watch(payload: unknown, ctx: ExtensionContext) {
    const id = Option.getOrNull(decodePayloadModel(payload))?.model
    const current = ctx.model
    const model =
      current !== undefined && current.id === id
        ? current
        : ctx.modelRegistry.getModelsOfType('chat').find((candidate) => candidate.id === id)
    if (model === undefined || loopbackAddress(model.baseUrl) === null) return
    const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model)
    if (!auth.ok) return
    const url = `${(auth.baseUrl ?? model.baseUrl).replace(/\/$/, '')}/models/status`
    // pi's headers already carry the key when the provider sends it in `Authorization`.
    const headers = new Headers()
    for (const [key, value] of Object.entries(auth.headers ?? {})) if (value !== null) headers.set(key, value)
    if (auth.apiKey !== undefined && !headers.has('authorization'))
      headers.set('authorization', `Bearer ${auth.apiKey}`)
    const first = await serverStatus(url, headers)
    const entry = first?.models.find((candidate) => candidate.id === model.id)
    if (first === null || entry === undefined || entry.loaded) return
    watching?.abort()
    const control = new AbortController()
    watching = control
    const started = Date.now()
    const perGb = (first.load_time_observations ?? 0) >= 2 ? (first.load_seconds_per_gb_estimate ?? null) : null
    const size = entry.estimated_size ?? null
    const estimateMs = perGb === null || size === null ? null : Math.max(3, 1 + (size / 1024 ** 3) * perGb) * 1000
    while (!control.signal.aborted) {
      const elapsed = Date.now() - started
      const status = await serverStatus(url, headers)
      if (control.signal.aborted) return
      const loaded = status?.models.find((candidate) => candidate.id === model.id)?.loaded
      if (loaded === undefined || elapsed > LOAD_WATCH_MS) return stop(ctx)
      const percent = loaded ? 100 : estimateMs === null ? null : Math.min(99, Math.round((elapsed / estimateMs) * 100))
      const load: ModelLoad = { model: model.name, percent, loadedInMs: loaded ? elapsed : null }
      ctx.ui.setStatus(LOADING_KEY, JSON.stringify(load))
      if (loaded) {
        watching = null
        return
      }
      await new Promise((resolve) => setTimeout(resolve, LOAD_POLL_MS))
    }
  }

  pi.on('before_provider_request', (event, ctx) => {
    void watch(event.payload, ctx).catch(() => undefined)
  })
  pi.on('after_provider_response', (event, ctx) => {
    if (event.status >= 400) stop(ctx)
  })
  pi.on('agent_settled', (_event, ctx) => stop(ctx))
}

const LOAD_POLL_MS = 500
const LOAD_WATCH_MS = 15 * 60 * 1000

/** The part of an oMLX-style `/v1/models/status` answer the loading line needs. */
const ServerStatus = Schema.Struct({
  models: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      loaded: Schema.Boolean,
      estimated_size: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    }),
  ),
  load_seconds_per_gb_estimate: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  load_time_observations: Schema.optionalKey(Schema.Number),
})
type ServerStatus = typeof ServerStatus.Type

const decodeServerStatus = Schema.decodeUnknownOption(ServerStatus)
const decodePayloadModel = Schema.decodeUnknownOption(Schema.Struct({ model: Schema.String }))

/** The server's model status, or null when it has no such endpoint or does not answer. */
async function serverStatus(url: string, headers: Headers): Promise<ServerStatus | null> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(2000) }).catch(() => null)
  if (response === null || !response.ok) return null
  const body: unknown = await response.json().catch(() => null)
  return Option.getOrNull(decodeServerStatus(body))
}

const PIER_AUTHOR = {
  GIT_AUTHOR_NAME: 'pier',
  GIT_AUTHOR_EMAIL: 'pier@localhost',
  GIT_COMMITTER_NAME: 'pier',
  GIT_COMMITTER_EMAIL: 'pier@localhost',
}

const decodeSettings = Schema.decodeUnknownOption(SettingsData)
const decodePermission = Schema.decodeUnknownOption(PermissionData)
const decodeOrigin = Schema.decodeUnknownOption(OriginData)
const decodePermissionMode = Schema.decodeUnknownOption(PermissionModeSchema)
const decodeCodemode = Schema.decodeUnknownOption(CodemodeSettingSchema)
const decodeLevel = Schema.decodeUnknownOption(ThinkingLevelSchema)
const decodeLocks = Schema.decodeUnknownOption(Schema.fromJsonString(TerminalLocks))
const decodeCode = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }))

const run = promisify(execFile)

function git(cwd: string, args: readonly string[], env: Readonly<Record<string, string>> = {}) {
  return run('git', [...args], { cwd, env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 })
}

/** The tree of every file git would track in `cwd` (ignored files left out), or null outside a git work tree. */
async function snapshot(cwd: string): Promise<string | null> {
  const inside = await git(cwd, ['rev-parse', '--is-inside-work-tree']).catch(() => null)
  if (inside?.stdout.trim() !== 'true') return null
  const index = (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).stdout.trim()
  return withScratchIndex(async (scratch) => {
    // Starting from a copy of the real index lets git skip files whose stat did not change.
    await copyFile(index, scratch).catch(() => undefined)
    await git(cwd, ['add', '-A'], { GIT_INDEX_FILE: scratch })
    return (await git(cwd, ['write-tree'], { GIT_INDEX_FILE: scratch })).stdout.trim()
  })
}

/**
 * Makes the working tree match the checkpoint `ref`: its files are written back and files it does not have are
 * removed. Ignored files and the index are left as they are.
 */
async function restore(cwd: string, ref: string): Promise<void> {
  if (!ref.startsWith(CHECKPOINT_REF_PREFIX)) throw new Error(`${ref} is not a pier checkpoint`)
  const current = await snapshot(cwd)
  if (current === null) throw new Error(`${cwd} is not in a git work tree`)
  const target = (await git(cwd, ['rev-parse', '--verify', `${ref}^{tree}`])).stdout.trim()
  const root = (await git(cwd, ['rev-parse', '--show-toplevel'])).stdout.trim()
  const added = await git(root, ['diff-tree', '-r', '-z', '--name-only', '--diff-filter=A', target, current])
  await withScratchIndex(async (scratch) => {
    await git(root, ['read-tree', target], { GIT_INDEX_FILE: scratch })
    await git(root, ['checkout-index', '-a', '-f'], { GIT_INDEX_FILE: scratch })
  })
  const extra = added.stdout.split('\0').filter((path) => path !== '')
  await Promise.all(extra.map((path) => rm(join(root, path), { force: true })))
}

async function withScratchIndex<A>(use: (path: string) => Promise<A>): Promise<A> {
  const scratch = join(tmpdir(), `pier-index-${randomUUID()}`)
  try {
    return await use(scratch)
  } finally {
    await rm(scratch, { force: true })
  }
}

function locksFile(): string {
  return join(process.env.PIER_HOME ?? join(homedir(), '.pier'), TERMINAL_LOCKS)
}

async function readLocks(): Promise<TerminalLocks> {
  const text = await readFile(locksFile(), 'utf8').catch(() => null)
  return text === null ? {} : Option.getOrElse(decodeLocks(text), () => ({}))
}

async function updateLocks(f: (locks: TerminalLocks) => TerminalLocks): Promise<void> {
  const file = locksFile()
  await writeFile(`${file}.${process.pid}`, JSON.stringify(f(await readLocks())))
    .then(() => rename(`${file}.${process.pid}`, file))
    .catch(() => undefined)
}
