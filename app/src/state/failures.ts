import type { ModelInfo, ModelRef, ModelSettings, Provider, Turn } from '@pier/protocol'
import { providerUp, sameModel } from './models.ts'

/** Why the latest turn of a thread stopped, as the thread shows it: each kind has its own way back. */
export type TurnFailure =
  /**
   * A local server did not answer; `fallback` is a model on a provider that is up, for this turn. `key` tells this
   * failure from one of the same turn after a retry.
   */
  | {
      readonly _tag: 'Unreachable'
      readonly key: string
      readonly provider: Provider
      readonly fallback: ModelInfo | null
    }
  | { readonly _tag: 'SignIn'; readonly provider: Provider }
  /** `turn` counts the thread's turns from 1. */
  | { readonly _tag: 'Exited'; readonly turn: number; readonly log: string }
  | { readonly _tag: 'Error'; readonly message: string }

const UNREACHABLE = /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|fetch failed|connection error|socket hang up/i
const SIGNED_OUT =
  /\b401\b|unauthori[sz]ed|token (has )?expired|expired token|invalid (api key|token|credentials)|re-?authenticate|log ?in again|sign ?in again/i

export function failureOf(turn: Turn, number: number, settings: ModelSettings | null): TurnFailure | null {
  if (turn.status === 'exited') return { _tag: 'Exited', turn: number, log: turn.error ?? '' }
  if (turn.status !== 'failed') return null
  const message = turn.error ?? 'The run failed.'
  const provider = settings?.providers.find((candidate) => candidate.id === turn.provider)
  if (settings !== null && provider !== undefined) {
    if (provider.address !== null && (provider.status === 'not-running' || UNREACHABLE.test(message))) {
      return {
        _tag: 'Unreachable',
        key: `${turn.id}@${turn.durationMs}`,
        provider,
        fallback: fallbackFor(provider.id, settings),
      }
    }
    if (provider.kind === 'subscription' && SIGNED_OUT.test(message)) return { _tag: 'SignIn', provider }
  }
  return { _tag: 'Error', message }
}

/**
 * A model to answer one turn while `provider` is down: the default model, then the models of the `auto` rules, then
 * any model of a provider that is up.
 */
export function fallbackFor(provider: string, settings: ModelSettings): ModelInfo | null {
  const up = new Set(settings.providers.filter(providerUp).map((candidate) => candidate.id))
  const usable = (model: ModelInfo) => !model.virtual && model.provider !== provider && up.has(model.provider)
  const preferred: readonly (ModelRef | null)[] = [settings.defaultModel, ...settings.auto.map((rule) => rule.model)]
  const named = preferred.flatMap((ref) => settings.models.filter((model) => sameModel(model, ref) && usable(model)))
  return named[0] ?? settings.models.find(usable) ?? null
}
