import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import { entriesHere } from '../../domain/entries'
import { useNav } from '../../app/nav'
import { Header, SectionTitle, Empty } from '../../ui/primitives'
import { weekReview } from '../../domain/rules/plan'
import { ItemChip, askJarvis } from '../jarvis/JarvisChat'

/** Revue de la semaine (7 derniers jours) : fait, avancé, glissé, à venir, puis l'avis de Jarvis. */
export function ReviewView() {
  const { pop } = useNav()
  const w = useLiveQuery(async () => {
    const [tasks, projects, resolutions, entries, sessions, notes] = await Promise.all([
      db.tasks.filter((t) => !t.deletedAt).toArray(), db.projects.toArray(), db.resolutions.toArray(),
      entriesHere(), db.threadSessions.toArray(), db.notes.toArray(),
    ])
    return weekReview({ tasks, projects, resolutions, entries, sessions, notes }, new Date())
  }, [])
  if (!w) return <Header title="Ma semaine" onBack={pop} />
  const d = (x: Date) => format(x, 'EEE d MMM', { locale: fr })
  return (
    <>
      <Header title="Ma semaine" kicker={`${d(w.from)} → ${d(w.to)}`} onBack={pop} />
      <div className="px-4 pb-6">
        <p className="px-1 text-[17px] leading-snug">{w.headline}</p>
        <div className="mt-4 grid grid-cols-4 gap-2 text-center">
          {[[w.done.length, 'faites'], [w.created, 'créées'], [w.sessions, 'séances'], [w.notes, 'notes']].map(([n, l]) => (
            <div key={l as string} className="card px-1 py-2.5"><div className="num text-[22px] font-semibold">{n}</div><div className="text-[11.5px] text-ink-3">{l}</div></div>
          ))}
        </div>
        <button className="mt-4 w-full rounded-xl bg-accent/15 px-3 py-2.5 text-left text-[14.5px] font-semibold text-accent" onClick={() => void askJarvis('Fais la revue de ma semaine : ce qui a marché, ce qui glisse, et 3 ajustements concrets pour la semaine prochaine.', { preferAi: true })}>
          Demander l’analyse de Jarvis (IA)
        </button>
        {w.progress.length > 0 && (<>
          <SectionTitle>Suivis</SectionTitle>
          <div className="flex flex-wrap gap-2">{w.progress.map((p) => <span key={p.name} className="rounded-full bg-bg-2 px-3 py-1.5 text-[14px]">{p.name} <b className="num">+{p.n}</b></span>)}</div>
        </>)}
        {w.byProject.length > 0 && (<>
          <SectionTitle>Par projet</SectionTitle>
          <div className="flex flex-wrap gap-2">{w.byProject.map((p) => <span key={p.name} className="rounded-full bg-bg-2 px-3 py-1.5 text-[14px]">{p.name} <b className="num">{p.count}</b></span>)}</div>
        </>)}
        <SectionTitle count={w.slipped.length}>Ce qui glisse</SectionTitle>
        {w.slipped.length === 0 ? <Empty>Rien ne glisse. 👌</Empty> : (
          <>
            <p className="mb-2 px-1 text-[13px] text-ink-3">Reportées 3 fois ou plus, ou à la dérive : découpe-les en plus petit, donne-leur un créneau, ou lâche-les.</p>
            <div className="space-y-1.5">{w.slipped.map((t) => <ItemChip key={t.id} it={{ type: 'task', id: t.id, label: t.title, detail: t.status === 'drift' ? 'à la dérive' : `reportée ${t.snoozeCount}×` }} onGo={() => {}} />)}</div>
          </>
        )}
        <SectionTitle count={w.next.length}>À venir (7 jours)</SectionTitle>
        {w.next.length === 0 ? <Empty>Pas de date limite ni de tâche importante datée.</Empty> : (
          <div className="space-y-1.5">{w.next.map((t) => <ItemChip key={t.id} it={{ type: 'task', id: t.id, label: t.title, detail: format(new Date(t.hardDeadline ?? t.dueAt!), t.hardDeadline ? "'avant' EEE d" : 'EEE d HH:mm', { locale: fr }) }} onGo={() => {}} />)}</div>
        )}
        <SectionTitle count={w.done.length}>Fait</SectionTitle>
        {w.done.length === 0 ? <Empty>Aucune tâche cochée cette semaine.</Empty> : (
          <ul className="space-y-1 px-1 text-[14.5px]">{w.done.slice(-15).reverse().map((t) => <li key={t.id} className="flex gap-2"><span className="text-ok">✓</span><span className="flex-1">{t.title}</span><span className="text-[12px] text-ink-3">{format(new Date(t.completedAt!), 'EEE', { locale: fr })}</span></li>)}</ul>
        )}
      </div>
    </>
  )
}
