import type { SearchMatch, Turn } from '@pier/protocol'

/** A piece of a thread that search reads: something the user or pi wrote, or the argument of a call. */
export type Segment = { readonly text: string; readonly code: boolean }

/** How many characters of a message show before and after the match. */
const BEFORE = 24
const AFTER = 72

/** What search reads of a thread's turns, newest first: prompts and answers as prose, call arguments as code. */
export function segmentsOf(turns: readonly Turn[]): readonly Segment[] {
  return turns.toReversed().flatMap((turn) => [
    ...(turn.answer.trim() === '' ? [] : [{ text: turn.answer, code: false }]),
    ...turn.steps.toReversed().flatMap((step) => {
      switch (step._tag) {
        case 'Tool':
          return step.summary.trim() === '' ? [] : [{ text: step.summary, code: true }]
        case 'Permission':
          return step.subjects.map((text) => ({ text, code: true }))
        case 'Thought':
        case 'Note':
        case 'Compacted':
        case 'Checkpoint':
        case 'Retry':
          return []
      }
    }),
    ...(turn.prompt.trim() === '' ? [] : [{ text: turn.prompt, code: false }]),
  ])
}

/** The words of a query, lower-cased; an empty query has none. */
export function termsOf(query: string): readonly string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== '')
}

/**
 * How well a title matches: 0 when it starts with the query, 1 when a word of it does, 2 when every word of the query
 * is somewhere in it; null when it doesn't match.
 */
export function titleRank(title: string, terms: readonly string[]): number | null {
  const lower = title.toLowerCase()
  if (terms.length === 0 || !terms.every((term) => lower.includes(term))) return null
  const phrase = terms.join(' ')
  if (lower.startsWith(phrase)) return 0
  return lower.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(terms[0] ?? '')) ? 1 : 2
}

/** The first segment that holds every word of the query, as the text around the match. */
export function contentMatch(
  segments: readonly Segment[],
  terms: readonly string[],
): Extract<SearchMatch, { _tag: 'Content' }> | null {
  if (terms.length === 0) return null
  const phrase = terms.join(' ')
  const found = segments.find((segment) => {
    const lower = segment.text.toLowerCase()
    return terms.every((term) => lower.includes(term))
  })
  if (found === undefined) return null
  const lower = found.text.toLowerCase()
  const at = lower.includes(phrase) ? lower.indexOf(phrase) : lower.indexOf(terms[0] ?? '')
  return { _tag: 'Content', excerpt: excerptOf(found.text, at), code: found.code }
}

/** One line of `text` around `at`, cut with ellipses where it goes on. */
export function excerptOf(text: string, at: number): string {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1
  const lineEnd = text.indexOf('\n', at)
  const line = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd)
  const offset = at - lineStart
  const start = offset > BEFORE ? line.lastIndexOf(' ', offset - BEFORE) + 1 || offset - BEFORE : 0
  const end = Math.min(line.length, offset + AFTER)
  const middle = line.slice(start, end).replace(/\s+/g, ' ').trim()
  return `${start > 0 ? '…' : ''}${middle}${end < line.length ? '…' : ''}`
}
