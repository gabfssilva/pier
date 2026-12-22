import { useAtomValue } from '@effect/atom-react'
import type {
  AutoCondition,
  AutoRoute,
  AutoRule,
  ModelInfo,
  ModelSettings,
  Provider,
  ProviderModel,
  ProviderStatus,
} from '@pier/protocol'
import { AsyncResult } from 'effect/reactivity'
import { type ReactNode, useState } from 'react'
import { command, modelSettingsAtom } from '../../state/atoms.ts'
import { useCommand } from '../../state/commands.ts'
import { describeFailure } from '../../state/errors.ts'
import { formatTokens } from '../../state/format.ts'
import { modelName, providerUp, sameModel, usableModels } from '../../state/models.ts'
import { levelsOf } from '../../ui/composer.tsx'
import { Icon } from '../../ui/glyphs.tsx'
import { Menu, MenuItem } from '../../ui/Menu.tsx'
import { Present } from '../../ui/Present.tsx'
import { Failure } from '../../ui/Shell.tsx'

export default function ModelsScreen() {
  const result = useAtomValue(modelSettingsAtom)
  return AsyncResult.match(result, {
    onInitial: () => <div className="pier-notice">Loading…</div>,
    onFailure: ({ cause }) => <div className="pier-notice">{describeFailure(cause)}</div>,
    onSuccess: ({ value }) => <ModelsPage settings={value} />,
  })
}

function ModelsPage({ settings }: { readonly settings: ModelSettings }) {
  const setDefault = useCommand(command.setDefaultModel)
  const usable = usableModels(settings)
  const current = settings.models.find((info) => sameModel(info, settings.defaultModel)) ?? null
  const levels = current === null ? [] : levelsOf(current)

  return (
    <>
      <header className="pier-page-head">
        <h1 className="pier-page-title">Models</h1>
      </header>
      <Failure className="pier-new-error" />
      <section className="pier-section" aria-labelledby="models-defaults">
        <h2 id="models-defaults" className="pd-label">
          Defaults
        </h2>
        <div className="pd-card">
          <div className="pier-setting">
            <span className="pier-setting-name">Default model</span>
            <Select label="Default model" value={modelName(settings.models, settings.defaultModel)}>
              {usable.map((info) => (
                <MenuItem
                  key={`${info.provider}/${info.id}`}
                  checked={sameModel(info, settings.defaultModel)}
                  meta={info.virtual ? 'router' : info.provider}
                  onSelect={() =>
                    void setDefault({
                      payload: {
                        model: { provider: info.provider, id: info.id },
                        level:
                          settings.defaultLevel !== null && levelsOf(info).includes(settings.defaultLevel)
                            ? settings.defaultLevel
                            : null,
                      },
                    })
                  }
                >
                  {info.name}
                </MenuItem>
              ))}
            </Select>
          </div>
          {current?.virtual === true && settings.auto.length > 0 ? (
            <AutoPanel settings={settings} models={usable.filter((info) => !info.virtual)} />
          ) : null}
          {levels.length > 1 ? (
            <div className="pier-setting">
              <span className="pier-setting-name">Thinking level</span>
              <Select label="Thinking level" value={settings.defaultLevel ?? 'Default'}>
                {levels.map((level) => (
                  <MenuItem
                    key={level}
                    checked={settings.defaultLevel === level}
                    onSelect={() => void setDefault({ payload: { model: settings.defaultModel, level } })}
                  >
                    {level}
                  </MenuItem>
                ))}
              </Select>
            </div>
          ) : null}
        </div>
      </section>
      <Providers providers={settings.providers} />
    </>
  )
}

function Select({
  label,
  value,
  children,
}: {
  readonly label: string
  readonly value: string
  readonly children: ReactNode
}) {
  return (
    <Menu
      label={label}
      align="end"
      trigger={(props) => (
        <button type="button" className="pier-select" aria-label={`${label}: ${value}`} {...props}>
          <span>{value}</span>
          <Icon name="caret-down" className="pd-muted" />
        </button>
      )}
    >
      {children}
    </Menu>
  )
}

/** The latest thread `auto` routed, and what it picked. */
function LastRoute({ route }: { readonly route: AutoRoute }) {
  return (
    <div className="pier-route pd-small pd-up">
      <span className="pier-route-who">{routeWho(route)}</span>
      <span className="pd-tertiary">
        {['auto', route.requestedLevel].filter((part) => part !== null).join(' • ')} →{' '}
        {[route.model, route.level].filter((part) => part !== null).join(' • ')}
      </span>
    </div>
  )
}

function routeWho(route: AutoRoute): string {
  switch (route.condition) {
    case 'agent':
      return route.parentTitle === null
        ? route.threadTitle
        : `${route.threadTitle}, a child thread of ${route.parentTitle}`
    case 'trigger':
      return `${route.threadTitle}, started by a trigger`
    case 'otherwise':
      return route.threadTitle
  }
}

function AutoPanel({ settings, models }: { readonly settings: ModelSettings; readonly models: readonly ModelInfo[] }) {
  const setRules = useCommand(command.setAutoRules)

  function update(index: number, rule: AutoRule) {
    void setRules({ payload: { rules: settings.auto.map((current, at) => (at === index ? rule : current)) } })
  }

  return (
    <div className="pier-auto">
      <div className="pier-auto-text">
        <span className="pd-strong">How auto works</span>
        <span className="pd-small pd-muted">The first rule that matches picks the model and its thinking level.</span>
        {settings.lastRoute === null ? null : <LastRoute key={settings.lastRoute.at} route={settings.lastRoute} />}
      </div>
      <ol className="pier-rules" aria-label="Rules for auto">
        {settings.auto.map((rule, index) => {
          const info = settings.models.find((candidate) => sameModel(candidate, rule.model))
          return (
            <li
              key={rule.condition}
              className="pier-rule"
              aria-current={settings.lastRoute?.condition === rule.condition ? 'true' : undefined}
            >
              <span className="pier-rule-cond">{CONDITIONS[rule.condition]}</span>
              <Icon name="arrow" size="xs" />
              <span className="pier-rule-target">
                <Menu
                  label="Model"
                  align="end"
                  trigger={(props) => (
                    <button
                      type="button"
                      className="pier-rule-pick"
                      aria-label={`Model for ${RULE_SUBJECTS[rule.condition]}: ${modelName(settings.models, rule.model)}`}
                      {...props}
                    >
                      {modelName(settings.models, rule.model)}
                    </button>
                  )}
                >
                  {models.map((candidate) => (
                    <MenuItem
                      key={`${candidate.provider}/${candidate.id}`}
                      checked={sameModel(candidate, rule.model)}
                      meta={candidate.provider}
                      onSelect={() =>
                        update(index, {
                          ...rule,
                          model: { provider: candidate.provider, id: candidate.id },
                          level: levelsOf(candidate).includes(rule.level) ? rule.level : 'off',
                        })
                      }
                    >
                      {candidate.name}
                    </MenuItem>
                  ))}
                </Menu>
                <Menu
                  label="Thinking level"
                  align="end"
                  trigger={(props) => (
                    <button
                      type="button"
                      className="pier-rule-pick pier-rule-level"
                      aria-label={`Thinking level for ${RULE_SUBJECTS[rule.condition]}: ${rule.level}`}
                      {...props}
                    >
                      · {rule.level}
                    </button>
                  )}
                >
                  {(info === undefined ? [rule.level] : levelsOf(info)).map((level) => (
                    <MenuItem
                      key={level}
                      checked={rule.level === level}
                      onSelect={() => update(index, { ...rule, level })}
                    >
                      {level}
                    </MenuItem>
                  ))}
                </Menu>
              </span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

const CONDITIONS = {
  trigger: 'Started by a trigger',
  agent: (
    <>
      Started by <span className="pd-mono">agent()</span>
    </>
  ),
  otherwise: 'Otherwise',
} as const satisfies Record<AutoCondition, ReactNode>

/** Names each rule's pickers apart for assistive tech. */
const RULE_SUBJECTS = {
  trigger: 'a trigger',
  agent: 'agent()',
  otherwise: 'any other thread',
} as const satisfies Record<AutoCondition, string>

const STATUSES = {
  connected: { label: 'Connected', badge: 'pd-badge pd-badge-done' },
  'signed-in': { label: 'Signed in', badge: 'pd-badge pd-badge-done' },
  'not-running': { label: 'Not running', badge: 'pd-badge' },
  'signed-out': { label: 'Signed out', badge: 'pd-badge' },
} as const satisfies Record<ProviderStatus, { readonly label: string; readonly badge: string }>

const KINDS = { local: 'Local', remote: 'Remote', subscription: 'Subscription' } as const satisfies Record<
  Provider['kind'],
  string
>

/**
 * A provider that is up and has models in auto gets a full card with its models; the rest share a grid of small cards,
 * and a small one with models opens into a full card.
 */
function Providers({ providers }: { readonly providers: readonly Provider[] }) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set())
  const full = providers.filter((provider) => featured(provider) || opened.has(provider.id))
  const small = providers.filter((provider) => !featured(provider) && !opened.has(provider.id))

  return (
    <section className="pier-section pier-section-gap" aria-labelledby="models-providers">
      <h2 id="models-providers" className="pd-label">
        Providers
      </h2>
      <Present items={full} keyOf={(provider) => provider.id}>
        {(provider) => (
          <ProviderCard
            provider={provider}
            open={featured(provider) ? !folded.has(provider.id) : true}
            onToggle={() =>
              featured(provider) ? setFolded(toggled(folded, provider.id)) : setOpened(toggled(opened, provider.id))
            }
          />
        )}
      </Present>
      <div className="pier-small-providers">
        <Present items={small} keyOf={(provider) => provider.id} enter="pd-fade" leave="pd-leave">
          {(provider) => <SmallProvider provider={provider} onOpen={() => setOpened(toggled(opened, provider.id))} />}
        </Present>
      </div>
    </section>
  )
}

function ProviderCard({
  provider,
  open,
  onToggle,
}: {
  readonly provider: Provider
  readonly open: boolean
  readonly onToggle: () => void
}) {
  const inAuto = provider.models.filter((model) => model.inAuto).length
  return (
    <div className="pd-card">
      <div className="pier-provider-head">
        <div className="pier-provider-main">
          <ProviderName provider={provider} />
          <span className="pier-provider-line">{providerLine(provider)}</span>
        </div>
        <span className="pier-provider-count">
          {inAuto}/{provider.models.length} in auto
        </span>
        <button
          type="button"
          className="pd-btn pd-btn-icon"
          aria-label={`${open ? 'Collapse' : 'Expand'} ${provider.name}`}
          aria-expanded={open}
          onClick={onToggle}
        >
          <Icon name="caret-down" className="pd-caret-flip" />
        </button>
      </div>
      <div className="pd-fold" data-open={open}>
        <div>
          {provider.models.map((model) => (
            <ModelRow key={model.id} provider={provider.id} model={model} />
          ))}
        </div>
      </div>
    </div>
  )
}

function SmallProvider({ provider, onOpen }: { readonly provider: Provider; readonly onOpen: () => void }) {
  const signIn = useCommand(command.signIn)
  return (
    <div className="pd-card pier-small-provider">
      <div className="pier-provider-main">
        <ProviderName provider={provider} />
        <span className="pier-provider-line">{providerLine(provider)}</span>
      </div>
      {providerUp(provider) && provider.models.length > 0 ? (
        <button
          type="button"
          className="pd-btn pd-btn-icon"
          aria-label={`Show ${provider.name} models`}
          aria-expanded={false}
          onClick={onOpen}
        >
          <Icon name="caret-down" />
        </button>
      ) : null}
      {provider.status === 'signed-out' ? (
        <button
          type="button"
          className="pd-btn pd-btn-secondary pd-btn-sm"
          aria-label={`Sign in to ${provider.name} in a terminal`}
          onClick={() => void signIn({ payload: { provider: provider.id } })}
        >
          Sign in in terminal
        </button>
      ) : null}
    </div>
  )
}

function ProviderName({ provider }: { readonly provider: Provider }) {
  const status = STATUSES[provider.status]
  return (
    <span className="pier-provider-name">
      <span className="pd-strong">{provider.name}</span>
      <span className={status.badge}>{status.label}</span>
    </span>
  )
}

function ModelRow({ provider, model }: { readonly provider: string; readonly model: ProviderModel }) {
  const setInAuto = useCommand(command.setModelInAuto)
  return (
    <div className="pier-model-row">
      <span className="pier-model-id">{model.id}</span>
      <span className="pier-model-ctx">{formatTokens(model.contextWindow)} context</span>
      <label className="pd-switch">
        <input
          type="checkbox"
          role="switch"
          aria-checked={model.inAuto}
          aria-label={`Use ${model.name} in auto`}
          checked={model.inAuto}
          onChange={(event) =>
            void setInAuto({ payload: { model: { provider, id: model.id }, inAuto: event.target.checked } })
          }
        />
        <span className="pd-switch-track">
          <span className="pd-switch-thumb" />
        </span>
      </label>
    </div>
  )
}

/** `Local · 127.0.0.1:8123 · openai-completions`, `Remote · API key`, `Subscription`. */
function providerLine(provider: Provider): ReactNode {
  const kind = KINDS[provider.kind]
  if (provider.status === 'signed-out') return kind
  if (provider.status === 'not-running') {
    return provider.via === null ? (
      kind
    ) : (
      <>
        {kind} · via <span className="pd-mono">{provider.via}</span>
      </>
    )
  }
  if (!featured(provider)) return `${kind} · none in auto`
  return (
    <>
      {kind}
      {provider.address === null ? null : (
        <>
          {' · '}
          <span className="pd-mono">{provider.address}</span>
        </>
      )}
      {provider.via === null ? null : provider.via === 'API key' ? (
        ' · API key'
      ) : (
        <>
          {' · '}
          <span className="pd-mono">{provider.via}</span>
        </>
      )}
    </>
  )
}

function featured(provider: Provider): boolean {
  return providerUp(provider) && provider.models.some((model) => model.inAuto)
}

function toggled(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set)
  if (!next.delete(id)) next.add(id)
  return next
}
