import { Option, Schema } from 'effect'
import type { SessionHeader, ViewEntry } from './wire.ts'
import { decodeEntryLink, decodeHeader, decodeUsageCarrier, decodeViewEntry } from './wire.ts'

/** Tokens and US dollars a session spent, over every branch. */
export type UsageTotals = { readonly input: number; readonly output: number; readonly cost: number }

/** A session file reduced to its header, the entries on the path from the root to the latest entry, and its usage. */
export type SessionFile = {
  readonly header: SessionHeader
  readonly entries: readonly ViewEntry[]
  readonly usage: UsageTotals
}

export const NO_USAGE: UsageTotals = { input: 0, output: 0, cost: 0 }

/**
 * Parses a pi session file. The file is a tree (`id`/`parentId`); the view follows the path that ends at the last
 * entry written, which is where pi continues. Usage counts every entry, as pi's own session stats do. Lines that are
 * not JSON or not an entry are skipped.
 */
export function parseSession(text: string): SessionFile | null {
  const values = text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => Option.toArray(decodeJson(line)))
  const header = values.map((value) => decodeHeader(value)).find(Option.isSome)
  if (header === undefined) return null

  const links = values.flatMap((value) =>
    Option.toArray(decodeEntryLink(value).pipe(Option.map((link) => ({ link, value })))),
  )
  const byId = new Map(links.map((entry) => [entry.link.id, entry]))

  // Walks from the leaf to the root. Sessions can hold thousands of entries, so this is a loop rather than recursion;
  // the length bound stops a malformed file whose parents form a cycle.
  function pathFromLeaf(): readonly unknown[] {
    const path: unknown[] = []
    let entry = byId.get(links.at(-1)?.link.id ?? '')
    while (entry !== undefined && path.length < links.length) {
      path.push(entry.value)
      entry = entry.link.parentId === null ? undefined : byId.get(entry.link.parentId)
    }
    return path.toReversed()
  }

  const usage = values
    .flatMap((value) => Option.toArray(decodeUsageCarrier(value)))
    .map((carrier) => (carrier.type === 'message' ? carrier.message.usage : carrier.usage))
    .reduce(
      (total, next) => ({
        input: total.input + next.input,
        output: total.output + next.output,
        cost: total.cost + next.cost.total,
      }),
      NO_USAGE,
    )

  return {
    header: header.value,
    entries: pathFromLeaf().flatMap((value) => Option.toArray(decodeViewEntry(value))),
    usage,
  }
}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))
