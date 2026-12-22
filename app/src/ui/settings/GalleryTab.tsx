import { useAtomValue } from '@effect/atom-react'
import type { GalleryPackage } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useEffect, useState } from 'react'
import { galleryAtom, isPackageSource, packagesCommand } from '../../state/packages.ts'
import { Busy, SourceAction } from './bits.tsx'
import { describeSettingsFailure, useSettingsCommand } from './command.ts'

/** The pi packages tab: npm packages with the `pi-package` keyword, searched as the user types. */
export function GalleryTab({ query }: { readonly query: string }) {
  const source = query.trim()
  const searched = useDebounced(isPackageSource(source) ? '' : source, 300)
  const result = useAtomValue(galleryAtom(searched))
  const install = useSettingsCommand(packagesCommand.install)
  const [installing, setInstalling] = useState(false)

  return (
    <div className="pier-pkg-stack">
      {isPackageSource(source) ? (
        <SourceAction
          verb="Install"
          source={source}
          busy={installing ? 'Installing' : null}
          onRun={() => {
            setInstalling(true)
            void install({ payload: { source } }).then(() => setInstalling(false))
          }}
        />
      ) : null}
      {AsyncResult.match(result, {
        onInitial: () => <p className="pier-pkg-note pd-shim">Searching…</p>,
        onFailure: ({ cause }) => <p className="pier-pkg-note">{describeSettingsFailure(cause)}</p>,
        onSuccess: ({ value }) =>
          value.length === 0 ? (
            <p className="pier-pkg-note">No matches</p>
          ) : (
            <div className="pd-card pd-card-list pier-pkg-list">
              {value.map((item) => (
                <GalleryRow key={item.name} item={item} />
              ))}
            </div>
          ),
      })}
    </div>
  )
}

function GalleryRow({ item }: { readonly item: GalleryPackage }) {
  const install = useSettingsCommand(packagesCommand.install)
  const [state, setState] = useState<'idle' | 'busy' | 'done'>(item.installed ? 'done' : 'idle')
  const [justNow, setJustNow] = useState(false)

  async function run() {
    setState('busy')
    const done = await install({ payload: { source: item.source } })
    setJustNow(Option.isSome(done))
    setState(Option.isSome(done) ? 'done' : 'idle')
  }

  return (
    <div className="pier-pkg-item">
      <div className="pier-pkg-row">
        <span className="pier-pkg-main">
          <span className="pier-pkg-title">
            <span className="pier-pkg-name">{item.name}</span>
            <span className="pier-pkg-version">{item.version}</span>
          </span>
          {item.description === null ? null : <span className="pier-pkg-desc">{item.description}</span>}
        </span>
        {state === 'idle' ? (
          <button type="button" className="pd-btn pd-btn-secondary pd-btn-sm" onClick={() => void run()}>
            Install
          </button>
        ) : state === 'busy' ? (
          <Busy label="Installing" />
        ) : (
          <span className={justNow ? 'pd-badge pd-badge-done pd-pop' : 'pd-badge pd-badge-done'}>Installed</span>
        )}
      </div>
    </div>
  )
}

function useDebounced(value: string, ms: number): string {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
}
