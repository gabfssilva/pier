import type { ModelInfo, ModelRef, Provider, ThinkingLevel } from '@pier/protocol'
import type { PiModel } from './pi/wire.ts'

/** A model of pi's catalog with what the host needs beyond `ModelInfo`. */
export type CatalogEntry = {
  readonly info: ModelInfo
  readonly api: string
  readonly baseUrl: string
  readonly levels: readonly ThinkingLevel[]
}

/** pi's models by `provider/id`, in pi's order. */
export type Catalog = ReadonlyMap<string, CatalogEntry>

export function catalogOf(models: readonly PiModel[]): Catalog {
  return new Map(
    models
      .filter((model) => model.type === undefined || model.type === 'chat')
      .map((model) => {
        const virtual = model.api === VIRTUAL_API
        const info: ModelInfo = {
          provider: model.provider,
          id: model.id,
          name: model.name,
          reasoning: model.reasoning,
          input: model.input,
          contextWindow: model.contextWindow,
          maxTokens: model.maxTokens,
          cost: { input: model.cost.input, output: model.cost.output },
          virtual,
        }
        const entry: CatalogEntry = {
          info,
          api: model.api,
          baseUrl: model.baseUrl,
          levels: virtual ? [] : levelsOf(model),
        }
        return [`${model.provider}/${model.id}`, entry] as const
      }),
  )
}

export function lookup(catalog: Catalog, ref: ModelRef): CatalogEntry | null {
  return catalog.get(`${ref.provider}/${ref.id}`) ?? null
}

/**
 * The thinking levels pi accepts for a model, as pi's `getSupportedThinkingLevels` decides them: `off` alone without
 * reasoning; otherwise the levels the model's map does not set to null, where `xhigh` and `max` need a mapping.
 */
export function levelsOf(model: Pick<PiModel, 'reasoning' | 'thinkingLevelMap'>): readonly ThinkingLevel[] {
  if (!model.reasoning) return ['off']
  const map = model.thinkingLevelMap ?? {}
  return LEVELS.filter((level) =>
    level === 'xhigh' || level === 'max' ? typeof map[level] === 'string' : map[level] !== null,
  )
}

/** What the host knows about the user's sign-ins, without any credential. */
export type Accounts = {
  /** Providers with stored credentials, and whether they are an account (`oauth`) or an API key. */
  readonly stored: ReadonlyMap<string, 'oauth' | 'api_key'>
  /** Local servers by base URL, and whether they answered. */
  readonly reachable: ReadonlyMap<string, boolean>
}

/** The providers of the Models settings: those pi has models for, then the subscriptions the user has not signed in to. */
export function providersOf(
  catalog: Catalog,
  accounts: Accounts,
  inAuto: (ref: ModelRef) => boolean,
): readonly Provider[] {
  const entries = [...catalog.values()].filter((entry) => !entry.info.virtual)
  const ids = [...new Set(entries.map((entry) => entry.info.provider))]
  const listed = ids.map((id): Provider => {
    const models = entries.filter((entry) => entry.info.provider === id)
    const first = models[0]
    const address = first === undefined ? null : loopbackAddress(first.baseUrl)
    const stored = accounts.stored.get(id)
    const base = {
      id,
      name: PROVIDER_NAMES[id] ?? id,
      models: models.map((entry) => ({
        id: entry.info.id,
        name: entry.info.name,
        contextWindow: entry.info.contextWindow,
        inAuto: inAuto(entry.info),
      })),
    }
    if (address !== null && first !== undefined) {
      const reachable = accounts.reachable.get(first.baseUrl) ?? false
      return { ...base, kind: 'local', status: reachable ? 'connected' : 'not-running', address, via: first.api }
    }
    return {
      ...base,
      kind: SUBSCRIPTIONS[id] === undefined ? 'remote' : 'subscription',
      status: 'signed-in',
      address: null,
      via: stored === 'oauth' ? 'Account' : 'API key',
    }
  })
  const signedOut = Object.entries(SUBSCRIPTIONS)
    .filter(([id]) => !ids.includes(id))
    .map(
      ([id, name]): Provider => ({
        id,
        name,
        status: accounts.stored.has(id) ? 'signed-in' : 'signed-out',
        kind: 'subscription',
        address: null,
        via: null,
        models: [],
      }),
    )
  return [...listed, ...signedOut]
}

/** `127.0.0.1:8123` when the URL points at this machine, else null. */
export function loopbackAddress(url: string): string | null {
  const parsed = URL.parse(url)
  if (parsed === null || !LOOPBACK.has(parsed.hostname)) return null
  const port = parsed.port !== '' ? parsed.port : parsed.protocol === 'https:' ? '443' : '80'
  return `${parsed.hostname}:${port}`
}

/** Whether a project's `defaultTools` setting turns codemode on. */
export function codemodeIn(tools: readonly string[] | null): boolean {
  if (tools === null || tools.includes('-codemode')) return false
  return tools.includes('+codemode') || tools.includes('codemode')
}

export const VIRTUAL_API = 'pi-virtual'

const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const satisfies readonly ThinkingLevel[]

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '0.0.0.0'])

/** Providers sold as a plan the user signs in to with `pi auth login`. */
const SUBSCRIPTIONS: Readonly<Record<string, string>> = {
  'openai-codex': 'ChatGPT plan',
  'github-copilot': 'GitHub Copilot',
  'kimi-coding': 'Kimi Code',
  meta: 'Meta Muse',
  xai: 'SuperGrok',
}

const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  ...SUBSCRIPTIONS,
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  google: 'Google',
  groq: 'Groq',
  mistral: 'Mistral',
  deepseek: 'DeepSeek',
  inception: 'Inception',
  lmstudio: 'LM Studio',
  ollama: 'Ollama',
  omlx: 'oMLX',
}
