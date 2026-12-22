import { useAtomValue } from '@effect/atom-react'
import type { InstalledPackage, PackageStatus, ResourceKind } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useState } from 'react'
import { installedAtom, isPackageSource, packagesCommand } from '../../state/packages.ts'
import { Present } from '../Present.tsx'
import { Busy, SourceAction, Switch } from './bits.tsx'
import { describeSettingsFailure, useSettingsCommand } from './command.ts'

/** The Installed tab: pi's packages, each opening to its resources, its update and its removal. */
export function InstalledTab({ query, onInstalled }: { readonly query: string; readonly onInstalled: () => void }) {
  const result = useAtomValue(installedAtom)
  const install = useSettingsCommand(packagesCommand.install)
  const [installing, setInstalling] = useState(false)
  const source = query.trim()

  async function installSource() {
    setInstalling(true)
    const done = await install({ payload: { source } })
    setInstalling(false)
    if (Option.isSome(done)) onInstalled()
  }

  return AsyncResult.match(result, {
    onInitial: () => <p className="pier-pkg-note">Loading…</p>,
    onFailure: ({ cause }) => <p className="pier-pkg-note">{describeSettingsFailure(cause)}</p>,
    onSuccess: ({ value }) => {
      const shown = isPackageSource(source) ? value : value.filter((item) => matches(item, source))
      return (
        <div className="pier-pkg-stack">
          {isPackageSource(source) ? (
            <SourceAction
              verb="Install"
              source={source}
              busy={installing ? 'Installing' : null}
              onRun={() => void installSource()}
            />
          ) : null}
          {shown.length === 0 ? (
            <p className="pier-pkg-note">{value.length === 0 ? 'No packages' : 'No matches'}</p>
          ) : (
            <div className="pd-card pd-card-list pier-pkg-list">
              <Present items={shown} keyOf={(item) => item.source} enter="pd-up" leave="pd-shrink">
                {(item) => <InstalledRow item={item} />}
              </Present>
            </div>
          )}
        </div>
      )
    },
  })
}

function InstalledRow({ item }: { readonly item: InstalledPackage }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const update = useSettingsCommand(packagesCommand.update)
  const remove = useSettingsCommand(packagesCommand.remove)
  const setEnabled = useSettingsCommand(packagesCommand.setResourceEnabled)

  async function run(label: string, work: () => Promise<Option.Option<unknown>>) {
    setBusy(label)
    setNote(null)
    const result = await work()
    setBusy(null)
    if (Option.isSome(result) && typeof result.value === 'string') setNote(result.value)
  }

  return (
    <div className="pier-pkg-item">
      <button type="button" className="pier-pkg-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="pier-pkg-main">
          <span className="pier-pkg-title">
            <span className="pier-pkg-name">{item.name}</span>
            {item.version === null ? null : <span className="pier-pkg-version">{item.version}</span>}
          </span>
          {item.description === null ? null : <span className="pier-pkg-desc">{item.description}</span>}
        </span>
        {busy === null ? <StatusBadge status={item.status} /> : <Busy label={busy} />}
      </button>
      <div className="pd-fold">
        <div>
          <div className="pier-pkg-detail">
            {item.resources.length === 0 ? (
              item.status === 'missing' ? null : (
                <p className="pier-pkg-none">No resources</p>
              )
            ) : (
              item.resources.map((resource) => (
                <div key={`${resource.kind}:${resource.path}`} className="pier-res">
                  <span className="pier-res-kind">{KIND_LABELS[resource.kind]}</span>
                  <span className="pier-res-name">{resource.name}</span>
                  <Switch
                    label={`Load ${resource.name}`}
                    checked={resource.enabled}
                    onChange={(enabled) =>
                      void setEnabled({
                        payload: { source: item.source, kind: resource.kind, path: resource.path, enabled },
                      })
                    }
                  />
                </div>
              ))
            )}
            <div className="pier-pkg-actions">
              <span className="pier-pkg-source">{note ?? item.source}</span>
              <button
                type="button"
                className="pd-btn pd-btn-secondary pd-btn-sm"
                disabled={busy !== null}
                onClick={() => void run('Updating', () => update({ payload: { source: item.source } }))}
              >
                Update
              </button>
              <button
                type="button"
                className="pd-btn pd-btn-secondary pd-btn-sm"
                disabled={busy !== null}
                onClick={() => void run('Removing', () => remove({ payload: { source: item.source } }))}
              >
                Remove
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function StatusBadge({ status }: { readonly status: PackageStatus }) {
  switch (status) {
    case 'works':
      return <span className="pd-badge pd-badge-done">Works</span>
    case 'off':
      return <span className="pd-badge">Off</span>
    case 'missing':
      return <span className="pd-badge pd-badge-needs">Not installed</span>
  }
}

const KIND_LABELS = {
  extensions: 'Extension',
  skills: 'Skill',
  prompts: 'Prompt',
  themes: 'Theme',
} as const satisfies Record<ResourceKind, string>

function matches(item: InstalledPackage, query: string): boolean {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== '')
  const text = `${item.name} ${item.description ?? ''} ${item.source}`.toLowerCase()
  return words.every((word) => text.includes(word))
}
