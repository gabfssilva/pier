import type { ThreadMeta } from '@pier/protocol'
import { StatusIcon } from '../glyphs.tsx'
import '../agents.css'

/** An opened child thread is an ordinary thread that says whose it is, and that it waits while it has no slot. */
export function ChildOf({ meta }: { readonly meta: ThreadMeta }) {
  if (meta.parent === null || meta.parent.kind !== 'child') return null
  return (
    <>
      <p className="pier-child-of">Child of {meta.parent.title}</p>
      {meta.status === 'queued' ? (
        <div className="pd-work pier-child-waiting pd-up" role="status">
          <StatusIcon status="queued" labelled={false} className="pier-child-glyph" />
          <span className="pd-step-label">Queued</span>
        </div>
      ) : null}
    </>
  )
}
