/** The children of each parent that hold a slot, and those that wait for one, in the order they asked. */
export type Slots = ReadonlyMap<string, { readonly running: readonly string[]; readonly waiting: readonly string[] }>

/** Adds a child: it runs when its parent has a free slot, otherwise it waits. Says whether it runs. */
export function claim(slots: Slots, parent: string, child: string, limit: number): readonly [boolean, Slots] {
  const current = slots.get(parent) ?? { running: [], waiting: [] }
  const runs = current.running.length < limit
  const next = runs
    ? { ...current, running: [...current.running, child] }
    : { ...current, waiting: [...current.waiting, child] }
  return [runs, new Map([...slots, [parent, next]])]
}

/** Runs a waiting child now, past the limit, as when the user sends it a message. */
export function force(slots: Slots, parent: string, child: string): Slots {
  const current = slots.get(parent)
  if (current === undefined || !current.waiting.includes(child)) return slots
  const next = { running: [...current.running, child], waiting: current.waiting.filter((id) => id !== child) }
  return new Map([...slots, [parent, next]])
}

/** A child ended or was cancelled: its slot goes to the first child that waits, which is returned. */
export function free(slots: Slots, parent: string, child: string, limit: number): readonly [string | null, Slots] {
  const current = slots.get(parent)
  if (current === undefined) return [null, slots]
  const running = current.running.filter((id) => id !== child)
  const waiting = current.waiting.filter((id) => id !== child)
  const started = running.length < limit ? (waiting[0] ?? null) : null
  const next = started === null ? { running, waiting } : { running: [...running, started], waiting: waiting.slice(1) }
  const rest = new Map([...slots].filter(([id]) => id !== parent))
  return [started, next.running.length === 0 && next.waiting.length === 0 ? rest : new Map([...rest, [parent, next]])]
}
