/**
 * Suivi (V0.21) : en haut de la page, la santé des données (contrôles de Jarvis), la charge des 7 jours
 * et la semaine écoulée ; puis les suivis, avec « Nouveau suivi ».
 */
import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import { useNav, type Screen } from '../../app/nav'
import { Button, SectionTitle } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { useToast } from '../../ui/Toast'
import { createResolution } from '../../domain/actions'
import { computeDataCheck, type DataCheck } from '../../domain/jarvis/checkup'
import { fixDataNow, OPT_NO, OPT_YES, runJarvis } from '../../domain/jarvis/run'
import { commandState, removeHygieneSteps, reviewFrom, type ReviewData, type ReviewState } from '../../domain/jarvis/hygiene'
import type { Ctx } from '../../domain/jarvis/parse'
import type { JournalEntry } from '../../domain/jarvis/journal'
import { weekLoad, type Finding } from '../../domain/rules/checkups'
import { fmtDuration, weekReview } from '../../domain/rules/plan'
import { useAgendaData } from '../calendar/useAgendaData'

const TONE: Record<Finding['level'], string> = { fix: 'bg-[#ff3b30]', warn: 'bg-[#ff9500]', info: 'bg-ink-3' }

const screenFor = (it: Finding['items'][number]): Screen =>
  it.type === 'task' ? { kind: 'task', id: it.id } : it.type === 'note' ? { kind: 'note', id: it.id } : it.type === 'project' ? { kind: 'project', id: it.id } : { kind: 'inbox' }

export function DataHealthCard() {
  const check = useLiveQuery(async () => (await db.meta.get('dataCheck'))?.value as DataCheck | undefined, [], undefined)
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
  const { push } = useNav()
  const toast = useToast()
  const [busy, setBusy] = useState<'check' | 'fix' | 'steps' | null>(null)
  // V0.46.2 : les étapes nées des découpages de la santé des données, à retirer d'un geste
  const steps = useLiveQuery(async () => {
    const ids = ((await db.meta.get('hygieneSteps'))?.value as string[] | undefined) ?? []
    if (!ids.length) return 0
    return (await db.tasks.bulkGet(ids)).filter((t) => t && !t.deletedAt && (t.status === 'active' || t.status === 'drift')).length
  }, [], 0)
  const dropSteps = async () => {
    setBusy('steps')
    try { const r = await removeHygieneSteps(); toast.show(r.message, r.undo ? { undo: r.undo } : undefined) } finally { setBusy(null) }
  }
  const keepSteps = async () => { await db.meta.put({ key: 'hygieneSteps', value: null }) }
  const [openId, setOpenId] = useState<string | null>(null)

  const recheck = async () => { setBusy('check'); try { await computeDataCheck() } finally { setBusy(null) } }
  const fix = async () => {
    setBusy('fix')
    try { const r = await fixDataNow(); toast.show(r.message, r.undo ? { undo: r.undo } : undefined) } finally { setBusy(null) }
  }
  const findings = check?.findings ?? []
  const score = check?.score ?? null
  const color = score === null ? 'text-ink-3' : score >= 85 ? 'text-[#34c759]' : score >= 60 ? 'text-[#ff9500]' : 'text-[#ff3b30]'
  const fixable = findings.some((f) => f.fix !== 'manual')

  return (
    <>
      <SectionTitle right={<button className="tap text-[13.5px] text-accent" disabled={busy !== null} onClick={recheck}>{busy === 'check' ? 'Contrôle…' : 'Relancer'}</button>}>Santé des données</SectionTitle>
      <div className="card p-4">
        <div className="flex items-center gap-4">
          <span className={`num text-[40px] leading-none font-semibold tracking-tight ${color}`}>{score ?? '–'}</span>
          <div className="min-w-0 flex-1 text-[13.5px] text-ink-2">
            {!check ? 'Pas encore contrôlé. Jarvis le fait chaque jour ; « Relancer » le fait maintenant.'
              : findings.length ? `${findings.length} point${findings.length > 1 ? 's' : ''} à revoir · contrôlé ${format(new Date(check.at), "EEEE HH'h'mm", { locale: fr })}`
                : `Tout est propre · contrôlé ${format(new Date(check.at), "EEEE HH'h'mm", { locale: fr })}`}
          </div>
        </div>
        {steps > 0 && (
          <div className="mt-3 rounded-2xl bg-bg-2 p-3">
            <p className="text-[14px]">{steps} étape{steps > 1 ? 's' : ''} créée{steps > 1 ? 's' : ''} en découpant tes tâches lors d’une correction. Jarvis ne découpe plus de lui-même.</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button disabled={busy !== null} onClick={() => void dropSteps()} className="rounded-xl bg-accent px-3 py-2.5 text-[14.5px] font-semibold text-accent-ink disabled:opacity-40">{busy === 'steps' ? 'Retrait…' : 'Retirer les étapes'}</button>
              <button disabled={busy !== null} onClick={() => void keepSteps()} className="rounded-xl bg-accent/15 px-3 py-2.5 text-[14.5px] font-semibold text-accent">Garder</button>
            </div>
          </div>
        )}
        {review && !allDone && <HygieneReview key={review.journalId} journalId={review.journalId} items={review.items} />}
        {fixable && (
          <>
            <Button variant="primary" className="mt-3 w-full" disabled={busy !== null} onClick={fix}>{busy === 'fix' ? 'Jarvis corrige…' : 'Corriger avec Jarvis'}</Button>
            <p className="mt-1.5 text-[12px] text-ink-3">Jarvis corrige seul la forme (titres, niveaux, doublons) et te demande avant de toucher au fond (projets, dates). Il ne découpe jamais une tâche de lui-même. Il passe aussi chaque jour.</p>
          </>
        )}
        {findings.length > 0 && (
          <ul className="mt-3 divide-y divide-line">
            {findings.map((f) => (
              <li key={f.id} className="py-2">
                <button className="flex w-full items-start gap-2.5 text-left" onClick={() => setOpenId(openId === f.id ? null : f.id)}>
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${TONE[f.level]}`} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14.5px] font-medium">{f.title}</span>
                    <span className="block text-[12.5px] text-ink-3">{f.detail}{f.fix === 'manual' ? ' · à toi de voir' : ''}</span>
                  </span>
                  <span className={`text-ink-3 transition-transform ${openId === f.id ? 'rotate-90' : ''}`} aria-hidden>›</span>
                </button>
                {openId === f.id && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5 pl-4.5">
                    {f.items.map((it) => (
                      <button key={it.id} onClick={() => push(screenFor(it))} className="max-w-full truncate rounded-full bg-bg-3 px-2.5 py-1 text-[12.5px]">{it.label}</button>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  )
}

/**
 * V0.46 : les changements de fond préparés par Jarvis, à cocher. Ce qui est décoché n'est plus reproposé avant 14 jours.
 * V0.57 : ce qui est déjà fait (ou dont l'objet n'existe plus) s'affiche à part, sans case : rien ne s'applique deux fois.
 */
function HygieneReview({ journalId, items }: { journalId: string; items: Array<{ label: string; state: ReviewState; soft: boolean }> }) {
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
      <p className="px-2 pb-1.5 text-[12px] text-ink-3">Rien n’est encore fait : coche ce que tu veux, puis applique. Ce qui est déjà en place n’est jamais refait.</p>
      {todo.map((i) => (
        <label key={i} className="flex min-h-[44px] items-center gap-3 rounded-xl px-2 py-1.5 text-[14px] active:bg-bg-3">
          <input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--c-accent)]" checked={Boolean(on[i])} onChange={() => setOn({ ...on, [i]: !on[i] })} />
          <span className={on[i] ? '' : 'text-ink-3'}>{items[i].label}</span>
        </label>
      ))}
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

export function LoadCard() {
  const { tasks, events } = useAgendaData()
  const now = new Date()
  const days = weekLoad(tasks, events, now)
  const max = Math.max(60, ...days.map((d) => Math.max(d.need, d.free)))
  return (
    <>
      <SectionTitle>Charge des 7 jours</SectionTitle>
      <div className="card p-4">
        <div className="flex items-end gap-2">
          {days.map((d) => {
            const over = d.need > d.free
            return (
              <div key={d.day.toISOString()} className="flex flex-1 flex-col items-center gap-1">
                <div className="relative flex h-24 w-full items-end justify-center">
                  <div className="absolute bottom-0 w-full rounded-md bg-bg-3" style={{ height: `${(d.free / max) * 100}%` }} title="Temps libre" />
                  <div className={`relative w-2/3 rounded-md ${over ? 'bg-[#ff3b30]' : 'bg-accent'}`} style={{ height: `${Math.max(d.need ? 4 : 0, (Math.min(d.need, max) / max) * 100)}%` }} title="Prévu" />
                </div>
                <span className="text-[11px] text-ink-3">{format(d.day, 'EEEEE', { locale: fr })}</span>
              </div>
            )
          })}
        </div>
        <p className="mt-2 text-[12.5px] text-ink-3">
          {days[0].tasks ? `Aujourd’hui : ${fmtDuration(days[0].need)} de tâches pour ${fmtDuration(days[0].free)} libres.` : 'Rien de prévu aujourd’hui.'}
          {' '}Barre pleine : durée prévue des tâches ; fond gris : temps libre (8 h–20 h moins tes rendez-vous).
          {days.some((d) => d.need > d.free) ? ' En rouge : plus que ce qui tient. Demande à Jarvis « allège ma journée ».' : ''}
        </p>
      </div>
    </>
  )
}

export function WeekCard() {
  const { push } = useNav()
  const data = useLiveQuery(async () => {
    const [tasks, projects, resolutions, entries, sessions, notes] = await Promise.all([
      db.tasks.toArray(), db.projects.toArray(), db.resolutions.toArray(), db.resolutionEntries.toArray(), db.threadSessions.toArray(), db.notes.toArray(),
    ])
    return weekReview({ tasks, projects, resolutions, entries, sessions, notes }, new Date())
  }, [], null)
  if (!data) return null
  return (
    <>
      <SectionTitle right={<button className="tap text-[13.5px] text-accent" onClick={() => push({ kind: 'review' })}>Revue complète</button>}>7 derniers jours</SectionTitle>
      <div className="card p-4">
        <p className="text-[14.5px]">{data.headline}</p>
        <div className="num mt-3 grid grid-cols-3 gap-2 text-center">
          <div><div className="text-[22px] font-semibold">{data.done.length}</div><div className="text-[11.5px] text-ink-3">faites</div></div>
          <div><div className="text-[22px] font-semibold">{data.created}</div><div className="text-[11.5px] text-ink-3">créées</div></div>
          <div><div className="text-[22px] font-semibold">{data.slipped.length}</div><div className="text-[11.5px] text-ink-3">qui glissent</div></div>
        </div>
        {data.byProject.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {data.byProject.slice(0, 6).map((p) => <span key={p.name} className="rounded-full bg-bg-3 px-2.5 py-1 text-[12.5px]">{p.name} · {p.count}</span>)}
          </div>
        )}
      </div>
    </>
  )
}

export function NewResolutionButton() {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [n, setN] = useState('')
  const [per, setPer] = useState<'week' | 'month' | 'year'>('week')
  const toast = useToast()
  const save = async () => {
    if (!name.trim()) return
    const goal = Number(n) >= 1 ? { n: Math.round(Number(n)), per } : undefined
    await createResolution({ name: name.trim(), goal })
    toast.show(`Suivi « ${name.trim()} » créé`)
    setOpen(false); setName(''); setN('')
  }
  return (
    <>
      <Button variant="tinted" className="w-full" onClick={() => setOpen(true)}>＋ Nouveau suivi</Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Nouveau suivi">
        <form className="space-y-3 pb-2" onSubmit={(e) => { e.preventDefault(); void save() }}>
          <input className="field" autoFocus placeholder="Nom (ex. Sport, Lecture, Appeler un ami)" value={name} onChange={(e) => setName(e.target.value)} />
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-[14.5px] text-ink-2">Objectif</span>
            <input type="number" inputMode="numeric" min={1} className="field num !w-20 text-center" placeholder="–" value={n} onChange={(e) => setN(e.target.value)} aria-label="Nombre de fois" />
            <span className="shrink-0 text-[14.5px] text-ink-2">fois par</span>
            <select className="field flex-1" value={per} onChange={(e) => setPer(e.target.value as typeof per)} aria-label="Période">
              <option value="week">semaine</option><option value="month">mois</option><option value="year">an</option>
            </select>
          </div>
          <p className="text-[12.5px] text-ink-3">Facultatif. Tu peux aussi dire à Jarvis « crée un suivi Sport, 3 fois par semaine ».</p>
          <Button variant="primary" type="submit" className="w-full" disabled={!name.trim()}>Créer</Button>
        </form>
      </Sheet>
    </>
  )
}
