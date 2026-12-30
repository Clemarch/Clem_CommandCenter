/** V0.63 : la proposition annoncée par le bandeau (la dernière ; les précédentes attendent dans l'Inbox). */
let current: string | null = null
const subs = new Set<() => void>()
const set = (id: string | null) => { current = id; subs.forEach((f) => f()) }

export const announceProposal = (inboxId: string): void => set(inboxId)
export const closeProposal = (): void => set(null)
export const proposalStore = {
  get: () => current,
  subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f) } },
}
