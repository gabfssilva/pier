import type { ThreadSummary } from '@pier/protocol'

/** A thread row and how deep it sits: child threads go under their parent in the order they started. */
export type ThreadRow = { readonly thread: ThreadSummary; readonly depth: 0 | 1 }

/**
 * Orders a project's threads for the sidebar. A thread whose parent is not in the list is shown as a top-level thread;
 * grandchildren are shown at the child depth, since the sidebar has two levels.
 */
export function threadRows(threads: readonly ThreadSummary[]): readonly ThreadRow[] {
  function descendants(parent: ThreadSummary, seen: ReadonlySet<string>): readonly ThreadRow[] {
    // The host lists a thread's children in the order they started.
    return threads
      .filter((thread) => thread.parentId === parent.id && !seen.has(thread.id))
      .flatMap((child) => [{ thread: child, depth: 1 } as const, ...descendants(child, new Set([...seen, child.id]))])
  }

  const ids = new Set(threads.map((thread) => thread.id))
  const roots = newest(threads.filter((thread) => thread.parentId === null || !ids.has(thread.parentId)))
  return roots.flatMap((root) => [{ thread: root, depth: 0 } as const, ...descendants(root, new Set([root.id]))])
}

function newest(threads: readonly ThreadSummary[]): readonly ThreadSummary[] {
  return threads.toSorted((a, b) => b.updatedAt - a.updatedAt)
}
