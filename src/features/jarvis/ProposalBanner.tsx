import { lazy, Suspense, useState, useSyncExternalStore } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNav } from '../../app/nav'
import { db } from '../../db/schema'
import { applyInboxPlan, type JarvisResult } from '../../domain/jarvis/run'
import { headline, notesOf, type Headline } from '../../domain/jarvis/proposal'
import { ABOVE_FLOATING } from '../../lib/chrome'
import { Button } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'
import { useLivePlan } from './useLivePlan'
import { closeProposal, proposalStore } from './proposalStore'

const ProposalSheet = lazy(() => import('./ProposalSheet').then((m) => ({ default: m.ProposalSheet })))

/**
 * V0.63 : Jarvis propose quelque chose. Deux lignes : le sujet, puis ce qui change ; « Voir » ouvre la fiche.
 * Le bandeau reste jusqu'à ta décision, et s'efface seul si la proposition est réglée ailleurs.
 */
export function ProposalBanner() {
  const id = useSyncExternalStore(proposalStore.subscribe, proposalStore.get)
  const item = useLiveQuery(() => (id ? db.inbox.get(id) : undefined), [id])
  const toast = useToast()
  const live = useLivePlan(item)
  const { stack } = useNav()
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!id || item?.id !== id || !item.aiPlan?.commands.length || item.status !== 'new' || item.deletedAt) return null
  const plan = item.aiPlan
  // La fiche se ferme d'abord : tant qu'elle est à l'écran, un message s'afficherait en haut
  const close = (say: () => void) => { setOpen(null); closeProposal(); window.setTimeout(say, 50) }
  const done = (r: JarvisResult) => close(() => toast.show(r.message, { undo: r.undo, tone: r.ok ? 'ok' : 'warn' }))
  const later = () => close(() => toast.show('Gardé pour plus tard : dans l’Inbox'))
  if (open === id) return <Suspense fallback={null}><ProposalSheet item={item} onDone={done} onLater={later} onClose={() => setOpen(null)} /></Suspense>
  // Ces deux pages montrent déjà la proposition ; un autre message passe devant, puis le bandeau revient
  const top = stack[stack.length - 1]?.kind
  if (top === 'inbox' || top === 'jarvis' || toast.visible) return null
  // V0.76 : plusieurs suites se valent : à toi de choisir dans la fiche, pas à l'aveugle ici
  const h = plan.choices ? { title: plan.fiche?.title ?? 'Plusieurs suites possibles', text: plan.choices.map((c) => c.label).join(' · ') } as Headline : headline(live.shown.map((i) => live.changes[i]))
  const notes = notesOf(plan).length
  const apply = async () => { setBusy(true); try { done(await applyInboxPlan(id)) } finally { setBusy(false) } }
  return (
    <section aria-label="Proposition de Jarvis" className="toast glass anim-fade vv-fix fixed inset-x-3 z-30 rounded-[20px] p-3.5" style={{ bottom: ABOVE_FLOATING, background: 'var(--c-toast)' }}>
      <div className="flex items-start">
        <div className="min-w-0 flex-1" aria-live="polite">
          <p className="text-[12.5px] text-ink-3">Jarvis propose{notes > 0 && <span className="text-[color:var(--c-lv2)]"> · {notes > 1 ? `${notes} points` : '1 point'} à savoir</span>}</p>
          <p className="mt-0.5 block wrap-anywhere text-[16.5px] leading-snug font-bold">{h.title}</p>
          {(h.row || h.text) && (
            <p className="mt-0.5 max-h-[30dvh] overflow-y-auto text-[14.5px] text-ink-2 wrap-anywhere">
              {h.row && <>{h.row.label} {h.row.from && <><s className="num text-ink-3"><span className="sr-only">avant </span>{h.row.from}</s> </>}<b className="num font-semibold text-[color:var(--c-lv1)]">{h.row.to}</b></>}
              {h.row && h.text && ' · '}{h.text}
            </p>
          )}
        </div>
        <button aria-label="Fermer, garder dans l’Inbox" className="tap -mt-2.5 -mr-2.5 shrink-0 text-[20px] text-ink-3" onClick={later}>×</button>
      </div>
      <div className="mt-3 flex gap-2">
        <Button className="flex-1" onClick={() => setOpen(id)}>Voir</Button>
        {!plan.choices && <Button variant="primary" className="flex-1" disabled={busy} onClick={() => void apply()}>Appliquer</Button>}
      </div>
    </section>
  )
}
