import type { ThinkingLevel } from '@pier/protocol'
import { AutoCondition, AutoRule, ModelRef, ThinkingLevel as ThinkingLevelSchema } from '@pier/protocol'
import { Schema } from 'effect'

/** `~/.pier/auto.json`: the rules of the `auto` model and the models it may pick. Read by the host and the pi extension. */
export const AutoConfig = Schema.Struct({
  rules: Schema.Array(AutoRule),
  /** The models `auto` may route to; a rule whose model is not listed is skipped. */
  inAuto: Schema.Array(ModelRef),
})
export type AutoConfig = typeof AutoConfig.Type

export const AUTO_MODEL = { provider: 'pier', id: 'auto' } as const satisfies ModelRef

export const decodeAutoConfig = Schema.decodeUnknownOption(Schema.fromJsonString(AutoConfig))

/** `last-route.json` in pier's folder: the extension writes each decision `auto` makes for a prompt. */
export const LAST_ROUTE_FILE = 'last-route.json'

export const LastRoute = Schema.Struct({
  sessionId: Schema.String,
  condition: AutoCondition,
  requestedLevel: Schema.NullOr(ThinkingLevelSchema),
  model: ModelRef,
  level: ThinkingLevelSchema,
  /** Unix milliseconds. */
  at: Schema.Number,
})
export type LastRoute = typeof LastRoute.Type

export const decodeLastRoute = Schema.decodeUnknownOption(Schema.fromJsonString(LastRoute))

/** Rules for a missing file: everything goes to pi's default model. */
export function defaultAutoConfig(model: ModelRef | null, level: ThinkingLevel | null): AutoConfig {
  return model === null
    ? { rules: [], inAuto: [] }
    : { rules: [{ condition: 'otherwise', model, level: level ?? 'medium' }], inAuto: [model] }
}

/**
 * The rule `auto` uses for a run started by `origin`: the first rule for that origin whose model is in auto, else the
 * first `otherwise` rule whose model is. Null when no rule applies.
 */
export function routeAuto(config: AutoConfig, origin: AutoCondition): AutoRule | null {
  const allowed = (rule: AutoRule) =>
    config.inAuto.some((model) => model.provider === rule.model.provider && model.id === rule.model.id)
  const rule =
    config.rules.find((candidate) => candidate.condition === origin && allowed(candidate)) ??
    config.rules.find((candidate) => candidate.condition === 'otherwise' && allowed(candidate))
  return rule ?? null
}

/** The run origin pier passes to pi with `--pier-origin`; anything else is `otherwise`. */
export function originOf(value: unknown): AutoCondition {
  return value === 'trigger' || value === 'agent' ? value : 'otherwise'
}
