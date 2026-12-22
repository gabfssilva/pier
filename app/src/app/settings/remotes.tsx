import { useAtomValue } from '@effect/atom-react'
import type { Remote, Remotes } from '@pier/protocol'
import { Predicate } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { describeFailure } from '../../state/errors.ts'
import { useReportedCommand } from '../../state/inbox.ts'
import { describeRemote, remoteCommand, remotesAtom } from '../../state/remote.ts'
import { StatusIcon } from '../../ui/glyphs.tsx'
import { Menu, MenuItem } from '../../ui/Menu.tsx'
import { Failure } from '../../ui/Shell.tsx'

export default function RemotesScreen() {
  const result = useAtomValue(remotesAtom)
  return AsyncResult.match(result, {
    onInitial: () => <div className="pier-notice">Loading…</div>,
    onFailure: ({ cause }) => <div className="pier-notice">{describeFailure(cause)}</div>,
    onSuccess: ({ value }) => <RemotesPage data={value} />,
  })
}

function RemotesPage({ data }: { readonly data: Remotes }) {
  const add = useReportedCommand(remoteCommand.add)
  return (
    <>
      <header className="pier-page-head">
        <h1 className="pier-page-title">Remotes</h1>
      </header>
      <Failure className="pier-new-error" />
      <section className="pier-section pier-section-gap" aria-labelledby="remotes-list">
        <h2 id="remotes-list" className="pd-label">
          Remotes
        </h2>
        {data.remotes.length > 0 ? (
          <div className="pd-card">
            {data.remotes.map((remote) => (
              <RemoteRow key={remote.alias} remote={remote} />
            ))}
          </div>
        ) : null}
        {data.hosts.length > 0 ? (
          <div>
            <Menu
              label="SSH hosts"
              trigger={(props) => (
                <button type="button" className="pd-btn pd-btn-secondary" {...props}>
                  Add a remote
                </button>
              )}
            >
              {data.hosts.map((alias) => (
                <MenuItem key={alias} onSelect={() => void add({ payload: { alias } })}>
                  {alias}
                </MenuItem>
              ))}
            </Menu>
          </div>
        ) : data.remotes.length === 0 ? (
          <p className="pier-list-empty">No SSH hosts</p>
        ) : null}
      </section>
    </>
  )
}

function RemoteRow({ remote }: { readonly remote: Remote }) {
  const add = useReportedCommand(remoteCommand.add)
  const remove = useReportedCommand(remoteCommand.remove)
  const { alias, state } = remote
  const opener = openRemote()
  return (
    <div className="pier-setting">
      {state._tag === 'Connecting' ? <StatusIcon status="working" /> : null}
      {state._tag === 'Connected' ? <StatusIcon status="done" /> : null}
      {state._tag === 'Failed' ? <StatusIcon status="failed" /> : null}
      <span className="pier-setting-name">{alias}</span>
      <span className={state._tag === 'Connecting' ? 'pd-shim' : 'pd-tertiary'}>{describeRemote(state)}</span>
      {state._tag === 'Connected' && opener !== null ? (
        <button
          type="button"
          className="pd-btn pd-btn-secondary pd-btn-sm"
          onClick={() => opener({ url: state.url, token: state.token })}
        >
          Open
        </button>
      ) : null}
      {state._tag === 'Failed' ? (
        <button type="button" className="pd-btn pd-btn-sm" onClick={() => void add({ payload: { alias } })}>
          Retry
        </button>
      ) : null}
      <button type="button" className="pd-btn pd-btn-sm" onClick={() => void remove({ payload: { alias } })}>
        Remove
      </button>
    </div>
  )
}

/** The desktop shell's way to open a window on a remote's host, or null in a browser, which can't hold its token. */
function openRemote(): ((connection: { readonly url: string; readonly token: string }) => void) | null {
  const shell: unknown = Reflect.get(globalThis, 'pier')
  const open: unknown = Predicate.isObject(shell) ? Reflect.get(shell, 'openRemote') : undefined
  return Predicate.isFunction(open) ? (connection) => Reflect.apply(open, shell, [connection]) : null
}
