import { useAtomValue } from '@effect/atom-react'
import { Predicate } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { router } from 'expo-router'
import { noticeTitle, UPDATES_PATH, updatesAtom } from '../state/updates.ts'
import './updates.css'

/** The sidebar card that says pi or pier updated, or that a newer pier is out, until Settings · Updates is seen. */
export function UpdateCard() {
  const notice = AsyncResult.getOrElse(useAtomValue(updatesAtom), () => null)?.notice ?? null
  if (notice === null) return null
  return (
    <button type="button" className="pd-update pier-update-card pd-up" onClick={openUpdates}>
      <span className="pd-strong">{noticeTitle(notice)}</span>
    </button>
  )
}

/** The pi version beside Updates in the Settings sidebar. */
export function UpdatesNavMeta() {
  const version = AsyncResult.getOrElse(useAtomValue(updatesAtom), () => null)?.pi.version ?? null
  return version === null ? null : <span className="pd-nav-meta">{version}</span>
}

/** Opens Settings · Updates: in the Settings window inside the desktop shell, in place elsewhere. */
function openUpdates(): void {
  const shell: unknown = Reflect.get(globalThis, 'pier')
  const open: unknown = Predicate.isObject(shell) ? Reflect.get(shell, 'openSettings') : undefined
  if (Predicate.isFunction(open)) Reflect.apply(open, shell, [UPDATES_PATH])
  else router.push(UPDATES_PATH)
}
