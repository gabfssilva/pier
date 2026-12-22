import { useAtomRefresh, useAtomValue } from '@effect/atom-react'
import type { Folder, Project } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { command, composerDefaultsAtom, folderAtom, nowAtom, sidebarAtom } from '../../state/atoms.ts'
import { useCommand } from '../../state/commands.ts'
import { describeFailure } from '../../state/errors.ts'
import { formatAge } from '../../state/format.ts'
import { Chevron, Icon, StatusIcon } from '../../ui/glyphs.tsx'
import { AppLink, newThreadHref, threadHref } from '../../ui/links.tsx'
import { Menu, MenuItem } from '../../ui/Menu.tsx'
import { type FolderChoice, FolderPicker, NewComposer, type Where } from '../../ui/NewComposer.tsx'
import { Segmented } from '../../ui/Segmented.tsx'
import { CollapsedHeader, Failure } from '../../ui/Shell.tsx'

export default function NewThreadScreen() {
  const { cwd } = useLocalSearchParams<{ cwd?: string }>()
  const sidebar = Option.getOrNull(AsyncResult.value(useAtomValue(sidebarAtom)))
  const projects = sidebar?.projects ?? []
  const path = cwd ?? projects[0]?.path ?? null
  return (
    <main className="pd-panel">
      <h1 className="pd-sr">New thread</h1>
      <CollapsedHeader />
      {path !== null ? (
        <NewThread key={path} path={path} projects={projects} />
      ) : sidebar === null ? null : (
        <div className="pier-new">
          <div className="pier-new-col">
            <div className="pier-new-bar">
              <FolderPicker current={null} folders={[]} onPick={openIn} />
            </div>
            <p className="pier-list-empty">No folders</p>
          </div>
        </div>
      )}
    </main>
  )
}

function NewThread({ path, projects }: { readonly path: string; readonly projects: readonly Project[] }) {
  const result = useAtomValue(folderAtom(path))
  const folder = Option.getOrNull(AsyncResult.value(result))
  const refreshFolder = useAtomRefresh(folderAtom(path))
  const refreshDefaults = useAtomRefresh(composerDefaultsAtom(path))
  const now = Option.getOrNull(AsyncResult.value(useAtomValue(nowAtom)))
  const [where, setWhere] = useState<Where>('local')
  const [branch, setBranch] = useState<string | null>(null)
  // "Not now" only puts the question off: the thread asks again, and nothing records a refusal pier could not undo.
  const [answer, setAnswer] = useState<'none' | 'later' | 'trusted'>('none')
  const setTrust = useCommand(command.setTrust)
  const project = projects.find((candidate) => candidate.path === path)
  const current: FolderChoice | null = project ?? folder
  const folders = project !== undefined || current === null ? projects : [current, ...projects]
  const git = folder?.isGit === true

  // A folder seen on an earlier visit shows at once; it is asked for again, in case its branch or threads moved.
  useEffect(() => {
    if (folder === null) return
    refreshFolder()
    refreshDefaults()
  }, [])

  async function trust() {
    const done = await setTrust({ payload: { path, trusted: true } })
    if (Option.isNone(done)) return
    setAnswer('trusted')
    refreshFolder()
  }

  return (
    <div className="pier-new">
      <div className="pier-new-col">
        <div className="pier-new-top">
          {folder?.trust === 'ask' && answer !== 'later' ? (
            <section className="pd-card pier-trust pd-up" aria-label={`Trust ${folder.name}`}>
              <span className="pd-strong pier-trust-text">Trust {folder.name}?</span>
              <button type="button" className="pd-btn pd-btn-secondary" onClick={() => setAnswer('later')}>
                Not now
              </button>
              <button type="button" className="pd-btn pd-btn-primary" onClick={() => void trust()}>
                Trust
              </button>
            </section>
          ) : answer === 'trusted' && folder?.trust === 'trusted' ? (
            <div className="pier-trusted pd-up" role="status">
              <StatusIcon status="done" labelled={false} draw />
              <span>Trusted {folder.name}</span>
            </div>
          ) : null}
        </div>
        <div className="pier-new-bar">
          <FolderPicker current={current} folders={folders} onPick={openIn} />
          {git && folder.branch !== null ? (
            <BranchPicker folder={folder} branch={branch ?? folder.branch} onChange={setBranch} />
          ) : null}
          <span className="pd-spacer" />
          {git ? (
            <Segmented
              label="Where the thread runs"
              options={[
                { value: 'local', label: 'Local' },
                { value: 'worktree', label: 'New worktree' },
              ]}
              value={where}
              onChange={setWhere}
            />
          ) : null}
        </div>
        <NewComposer path={path} where={git ? where : 'local'} branch={branch} />
        <div className="pier-new-status">
          {AsyncResult.isFailure(result) ? (
            <p className="pier-new-error" role="alert">
              {describeFailure(result.cause)}
            </p>
          ) : (
            <Failure className="pier-new-error" />
          )}
        </div>
        {folder === null || folder.recent.length === 0 ? null : (
          <section key={folder.name} className="pier-recent pd-up" aria-label="Recent threads">
            <div className="pier-recent-label">Recent in {folder.name}</div>
            {folder.recent.map((thread) => (
              <AppLink key={thread.id} className="pier-recent-row" href={threadHref(thread.id)}>
                <span className="pd-nav-mark">
                  <StatusIcon status={thread.status} />
                </span>
                <span className="pd-nav-text">{thread.title}</span>
                <span className="pier-recent-age">{now === null ? '' : formatAge(thread.updatedAt, now)}</span>
              </AppLink>
            ))}
          </section>
        )}
      </div>
    </div>
  )
}

function BranchPicker({
  folder,
  branch,
  onChange,
}: {
  readonly folder: Folder
  readonly branch: string
  readonly onChange: (branch: string | null) => void
}) {
  return (
    <Menu
      label="Branch"
      trigger={(props) => (
        <button type="button" className="pier-picker pier-picker-branch" aria-label={`Branch ${branch}`} {...props}>
          <Icon name="branch" size="sm" />
          <span className="pd-mono">{branch}</span>
          <Chevron className="pier-caret" />
        </button>
      )}
    >
      {folder.branches.map((name) => (
        <MenuItem key={name} checked={name === branch} onSelect={() => onChange(name === folder.branch ? null : name)}>
          <span className="pd-mono">{name}</span>
        </MenuItem>
      ))}
    </Menu>
  )
}

function openIn(path: string) {
  router.replace(newThreadHref(path))
}
