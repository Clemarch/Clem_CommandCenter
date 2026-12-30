import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { commandState, reviewFrom, type ReviewData, type ReviewState } from '../../domain/jarvis/hygiene'
import type { JournalEntry } from '../../domain/jarvis/journal'
import type { Command, Ctx } from '../../domain/jarvis/parse'
import { OPT_NO, OPT_YES, runJarvis } from '../../domain/jarvis/run'
import { useToast } from '../../ui/Toast'
import { ProposalLines } from './ProposalLines'

/** La proposition de la santé des données, affichée dans Suivi et sur la page « Jarvis » (rien si elle est répondue). */
export function HygieneReview() {
  // V0.46 : ce que Jarvis a préparé et qui attend ton accord (rangements, découpages, prochaines actions)
  // V0.57 : chaque ligne relue avec l'état actuel des données (déjà fait ? objet supprimé ?) et un libellé qui dit quoi et à quoi
  const raw = useLiveQuery(async () => {
    const [id, journal] = await Promise.all([db.meta.get('hygieneReview'), db.meta.get('jarvisJournal')])
    const r = reviewFrom(id?.value as string | undefined, (journal?.value as JournalEntry[] | undefined) ?? [])
    if (!r) return null
    const [tasks, notes, projects, links] = await Promise.all([db.tasks.toArray(), db.notes.toArray(), db.projects.toArray(), db.noteLinks.toArray()])
    return { review: r, data: { tasks, notes, projects, links } as ReviewData }
  }, [], null)
  const [labels, setLabels] = useState<{ id: string; lines: string[] } | null>(null)
  useEffect(() => {
    if (!raw) return
    let live = true
    void import('../../domain/jarvis/ai').then(({ summarize }) => {
      const ctx = { tasks: raw.data.tasks, notes: raw.data.notes, projects: raw.data.projects, lists: [], listItems: [], resolutions: [] } as unknown as Ctx
      if (live) setLabels({ id: raw.review.journalId, lines: raw.review.commands.map((c, i) => (c.kind === 'link' || c.kind === 'snooze' || !raw.review.lines[i] ? summarize([c], ctx) : raw.review.lines[i])) })
    })
    return () => { live = false }
  }, [raw])
  const review = raw && raw.review.commands.length ? {
    journalId: raw.review.journalId,
    items: raw.review.commands.map((c, i) => ({ label: (labels?.id === raw.review.journalId ? labels.lines[i] : undefined) ?? raw.review.lines[i] ?? '', state: commandState(c, raw.data), soft: c.kind === 'link' && c.b.type !== 'project' })),
  } : null
  // Tout est déjà fait (à la main, ou par une autre voie) : la proposition se ferme seule
  const allDone = Boolean(review && review.items.every((x) => x.state !== 'todo'))
  useEffect(() => {
    if (!allDone || !review) return
    void import('../../domain/jarvis/journal').then(async (J) => {
      const e = (await J.getJournal()).find((x) => x.id === review.journalId)
      if (e?.clarify && !e.clarify.answered) await J.patchJournal(review.journalId, { clarify: { ...e.clarify, answered: 'Déjà fait' } })
      await db.meta.put({ key: 'hygieneReview', value: null })
    })
  }, [allDone, review?.journalId])
  if (!review || allDone) return null
  return <ReviewList key={`${review.journalId}:${review.items.length}`} journalId={review.journalId} items={review.items} commands={raw!.review.commands} />
}

/**
 * V0.46 : les changements de fond préparés par Jarvis, à cocher. Ce qui est décoché n'est plus reproposé avant 14 jours.
 * V0.57 : ce qui est déjà fait (ou dont l'objet n'existe plus) s'affiche à part, sans case : rien ne s'applique deux fois.
 */
function ReviewList({ journalId, items, commands }: { journalId: string; commands: Command[]; items: Array<{ label: string; state: ReviewState; soft: boolean }> }) {
  const toast = useToast()
  const todo = items.flatMap((x, i) => (x.state === 'todo' ? [i] : []))
  const [on, setOn] = useState<Record<number, boolean>>(() => Object.fromEntries(todo.map((i) => [i, !items[i].soft])))
  const [busy, setBusy] = useState(false)
  const picked = todo.filter((i) => on[i])
  const doneCount = items.filter((x) => x.state !== 'todo').length
  const answer = async (yes: boolean) => {
    setBusy(true)
    try {
      const r = await runJarvis(yes ? OPT_YES : OPT_NO, { answer: journalId, keepIfMissed: false, ...(yes ? { pick: picked } : {}) })
      toast.show(yes ? r.message : 'D’accord : je ne le reproposerai pas avant 2 semaines', r.undo ? { undo: r.undo } : undefined)
    } finally { setBusy(false) }
  }
  return (
    <div className="mt-3 rounded-2xl bg-bg-2 p-2">
      <p className="px-2 pt-1 text-[13.5px] font-medium">À valider · {todo.length} changement{todo.length > 1 ? 's' : ''} proposé{todo.length > 1 ? 's' : ''} par Jarvis</p>
      <p className="px-2 pb-1.5 text-[12px] text-ink-3">Rien n’est encore fait : coche ce que tu veux, touche un élément surligné pour le changer, puis applique.</p>
      <ProposalLines commands={commands} at={{ journalId }} lines={items.map((x) => x.label)} row={(i, content) => items[i]?.state === 'todo' && (
        <label className="flex min-h-[44px] items-center gap-3 rounded-xl px-2 py-1.5 text-[14px] active:bg-bg-3">
          <input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--c-accent)]" checked={Boolean(on[i])} onChange={() => setOn({ ...on, [i]: !on[i] })} />
          <span className={`min-w-0 [overflow-wrap:anywhere] ${on[i] ? '' : 'opacity-50'}`}>{content}</span>
        </label>
      )} />
      {doneCount > 0 && (
        <details className="px-2 pt-1 text-[12.5px] text-ink-3">
          <summary>{doneCount} déjà fait{doneCount > 1 ? 's' : ''} ou sans objet</summary>
          <ul className="mt-1 space-y-0.5">{items.filter((x) => x.state !== 'todo').map((x, k) => <li key={k}>{x.state === 'done' ? '✓ ' : '— '}{x.label}{x.state === 'gone' ? ' (supprimé ou terminé)' : ''}</li>)}</ul>
        </details>
      )}
      <div className="mt-2 grid grid-cols-2 gap-2">
        <button disabled={!picked.length || busy} onClick={() => void answer(true)} className="rounded-xl bg-accent px-3 py-2.5 text-[14.5px] font-semibold text-accent-ink disabled:opacity-40">
          {picked.length === todo.length ? 'Tout appliquer' : `Appliquer ${picked.length}`}
        </button>
        <button disabled={busy} onClick={() => void answer(false)} className="rounded-xl bg-accent/15 px-3 py-2.5 text-[14.5px] font-semibold text-accent">Rien</button>
      </div>
    </div>
  )
}
