import type { DiffHunk, DiffLine, FileDiff } from '@pier/protocol'

/** One path of `git status --porcelain=v1 -z`: the index column, the work tree column and the path. */
export type StatusEntry = {
  readonly index: string
  readonly worktree: string
  readonly path: string
}

export function parseStatus(text: string): readonly StatusEntry[] {
  return text
    .split('\0')
    .filter((record) => record.length > 3)
    .map((record) => ({ index: record.charAt(0), worktree: record.charAt(1), path: record.slice(3) }))
}

export function isUntracked(entry: StatusEntry): boolean {
  return entry.index === '?'
}

export function isStaged(entry: StatusEntry): boolean {
  return entry.index !== ' ' && entry.index !== '?' && entry.index !== '!'
}

/** Lines added and removed per path from `git diff --numstat -z --no-renames`; binary files count as 0. */
export function parseNumstat(text: string): ReadonlyMap<string, { readonly added: number; readonly removed: number }> {
  return new Map(
    text
      .split('\0')
      .filter((record) => record !== '')
      .flatMap((record) => {
        const [added, removed, ...path] = record.split('\t')
        if (added === undefined || removed === undefined || path.length === 0) return []
        return [[path.join('\t'), { added: Number(added) || 0, removed: Number(removed) || 0 }] as const]
      }),
  )
}

/** The hunks of the unified diff of one file. */
export function parseDiff(path: string, text: string): FileDiff {
  const lines = text.split('\n')
  if (lines.some((line) => line.startsWith('Binary files ') || line === 'GIT binary patch')) {
    return { path, hunks: [], binary: true }
  }
  const starts = lines.flatMap((line, index) => (line.startsWith('@@') ? [index] : []))
  const hunks = starts.map((start, order) => hunkOf(lines.slice(start, starts[order + 1] ?? lines.length)))
  return { path, hunks, binary: false }
}

function hunkOf(lines: readonly string[]): DiffHunk {
  const header = lines[0] ?? ''
  const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(header)
  const body = lines.slice(1).filter((line) => line !== '' && !line.startsWith('\\'))
  // Deletions count on the old side, additions on the new one, and context on both.
  let old = Number(match?.[1] ?? 1)
  let current = Number(match?.[2] ?? 1)
  const parsed = body.map((line): DiffLine => {
    const text = line.slice(1)
    switch (line.charAt(0)) {
      case '+':
        current += 1
        return { kind: 'add', number: current - 1, text }
      case '-':
        old += 1
        return { kind: 'del', number: old - 1, text }
      default:
        old += 1
        current += 1
        return { kind: 'context', number: current - 1, text }
    }
  })
  return { header, lines: parsed }
}
