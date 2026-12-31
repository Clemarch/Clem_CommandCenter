import { useLiveQuery } from 'dexie-react-hooks'
import type { InboxItem } from '../../db/types'
import { liveProposal, type LivePlan } from '../../domain/jarvis/linked'
import type { Command } from '../../domain/jarvis/parse'
import { changesOf } from '../../domain/jarvis/proposal'

/** V1.01 : la proposition telle qu'elle est maintenant : ce qu'une autre vient de créer n'y est plus à créer. */
export function useLivePlan(item: InboxItem | undefined): LivePlan {
  const plan = item?.aiPlan
  const live = useLiveQuery(async () => (item?.aiPlan?.commands.length ? { id: item.id, ...(await liveProposal(item.aiPlan, item.id)) } : null), [item], null)
  // Le temps de la lecture, ou juste après une correction : la proposition telle qu'elle est gardée
  if (live && live.id === item?.id && live.commands.length === plan?.commands.length) return live
  const changes = plan?.commands.length ? changesOf(plan) : []
  return { commands: (plan?.commands ?? []) as Command[], changes, shown: changes.map((_, i) => i), notes: [] }
}
