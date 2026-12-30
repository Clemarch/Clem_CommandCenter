import type { InboxItem } from '../../db/types'
import { changesOf, commonSubject, notesOf, sourceOf } from '../../domain/jarvis/proposal'
import type { JarvisResult } from '../../domain/jarvis/run'
import { Sheet } from '../../ui/Sheet'
import { Proposal, ToKnow } from '../inbox/InboxView'

/** V0.63 : le détail d'une proposition : une case par action, avant → après, puis ce qu'il faut savoir. */
export function ProposalSheet({ item, onDone, onLater, onClose }: { item: InboxItem; onDone: (r: JarvisResult) => void; onLater: () => void; onClose: () => void }) {
  const plan = item.aiPlan!
  const changes = changesOf(plan)
  const subject = commonSubject(changes)
  const source = sourceOf(item.text)
  const day = subject ? changes.find((c) => c.rows)?.detail : undefined
  return (
    <Sheet open onClose={onClose}>
      <div className="px-1 pt-1 pb-2">
        <p className="text-[12.5px] text-ink-3">Jarvis propose{source && ` · ${source}`}</p>
        {/* V0.76 : la fiche dit déjà de quoi il s'agit */}
        {!plan.fiche && <h2 className="mt-0.5 text-[21px] leading-tight font-bold">{subject ?? `${changes.length} changements`}</h2>}
        {day && <p className="mt-0.5 text-[15px] text-ink-2 first-letter:uppercase">{day}</p>}
        <Proposal item={item} onDone={onDone} onLater={onLater} onLeave={onClose}><ToKnow notes={notesOf(plan)} /></Proposal>
      </div>
    </Sheet>
  )
}
