import type {
  Attachment,
  ModelInfo,
  ModelRef,
  ModelSettings,
  Provider,
  ProviderStatus,
  ThreadModel,
} from '@pier/protocol'

/** The model pill's text, `auto → Laguna S 2.1` for a router and `Laguna S 2.1` for a model, split around the model
 * name, which is the part that shortens when the pill runs out of room. */
export type ModelLabel = { readonly head: string; readonly name: string }

export function modelLabel(model: ThreadModel): ModelLabel {
  if (model.selected === null) return { head: '', name: 'No model' }
  return model.routed === null
    ? { head: '', name: model.selected.name }
    : { head: `${model.selected.name} → `, name: model.routed.name }
}

export function sameModel(a: ModelRef | null, b: ModelRef | null): boolean {
  return a !== null && b !== null && a.provider === b.provider && a.id === b.id
}

export function modelName(models: readonly ModelInfo[], ref: ModelRef | null): string {
  if (ref === null) return 'None'
  return models.find((model) => sameModel(model, ref))?.name ?? ref.id
}

/** A provider pi can call now. */
export function providerUp(provider: Provider): boolean {
  return provider.status === 'connected' || provider.status === 'signed-in'
}

/** The models the pickers offer: routers, and the models of providers that are up. */
export function usableModels(settings: ModelSettings): readonly ModelInfo[] {
  const up = new Set(settings.providers.filter(providerUp).map((provider) => provider.id))
  return settings.models.filter((info) => info.virtual || up.has(info.provider))
}

/** A model the model menu offers. `info` is null for the selected model once pi no longer lists it. */
export type ModelChoice = { readonly ref: ModelRef; readonly name: string; readonly info: ModelInfo | null }

/** One provider's part of the model menu, under its name as the Models settings show it. */
export type ModelGroup = {
  readonly provider: string
  readonly name: string
  /** Null once the Models settings no longer list the provider. */
  readonly status: ProviderStatus | null
  readonly models: readonly ModelChoice[]
}

export type ModelMenu = {
  /** Routers such as `auto`, above the providers. */
  readonly routers: readonly ModelChoice[]
  readonly groups: readonly ModelGroup[]
  /** Whether any provider is up; with none, the menu points to the Models settings. */
  readonly anyUp: boolean
}

/**
 * The model menu: the routers, then the models of each provider pi can call now, grouped in the order of the Models
 * settings. The selected model stays, under its provider, when the provider is down or pi no longer lists it. `query`
 * keeps the models whose name, id or provider matches it.
 */
export function modelMenu(settings: ModelSettings, selected: ThreadModel['selected'], query: string): ModelMenu {
  const current = selected?.ref ?? null
  const up = new Set(settings.providers.filter(providerUp).map((provider) => provider.id))
  const listed = settings.models.filter((info) => info.virtual || up.has(info.provider) || sameModel(info, current))
  const choices: readonly ModelChoice[] = [
    ...listed.map((info) => ({ ref: { provider: info.provider, id: info.id }, name: info.name, info })),
    ...(selected === null || listed.some((info) => sameModel(info, current))
      ? []
      : [{ ref: selected.ref, name: selected.name, info: null }]),
  ]
  const providers = new Map(settings.providers.map((provider) => [provider.id, provider] as const))
  const needle = query.trim().toLowerCase()
  const shown = choices.filter((choice) =>
    `${choice.name} ${choice.ref.id} ${choice.ref.provider} ${providers.get(choice.ref.provider)?.name ?? ''}`
      .toLowerCase()
      .includes(needle),
  )
  const order = new Set([...providers.keys(), ...shown.map((choice) => choice.ref.provider)])
  const groups = [...order].flatMap((id): readonly ModelGroup[] => {
    const models = shown.filter((choice) => choice.ref.provider === id && choice.info?.virtual !== true)
    const provider = providers.get(id)
    return models.length === 0
      ? []
      : [{ provider: id, name: provider?.name ?? id, status: provider?.status ?? null, models }]
  })
  return {
    routers: shown.filter((choice) => choice.info?.virtual === true),
    groups,
    anyUp: up.size > 0,
  }
}

/** The provider the model picker opens on: the selected model's, else the first. */
export function openGroup(menu: ModelMenu, selected: ModelRef | null): string | null {
  const holder = menu.groups.find((group) => group.models.some((choice) => sameModel(choice.ref, selected)))
  return (holder ?? menu.groups[0])?.provider ?? null
}

const CHARS_PER_TOKEN = 4
const IMAGE_TOKENS = 1200

/**
 * About how much of a model's context window a first message takes, in percent: its text, a fixed cost for each image,
 * and the whole of every other file, which pi reads once the message names it.
 */
export function draftPercent(text: string, attachments: readonly Attachment[], contextWindow: number): number {
  if (contextWindow <= 0) return 0
  const tokens = attachments.reduce(
    (total, file) =>
      total + (file.mimeType.startsWith('image/') ? IMAGE_TOKENS : (file.data.length * 3) / 4 / CHARS_PER_TOKEN),
    text.length / CHARS_PER_TOKEN,
  )
  return Math.min(100, (tokens / contextWindow) * 100)
}
