/**
 * La fiche d'un document (V0.52) : lire, demander à Jarvis, mettre ses dates dans l'agenda et les tâches. Pour un
 * itinéraire, le programme jour par jour (avec tes retouches), ce qui change depuis la version d'avant et les anciennes.
 */
import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { useNow } from '../../app/lifecycle'
import { useNav } from '../../app/nav'
import { db } from '../../db/schema'
import { deleteNote, setNoteMeta } from '../../domain/actions'
import { DOC_TYPES, docType, type DocType } from '../../domain/docRead'
import { projectForDoc } from '../../domain/docFiling'
import { indexStatus, refreshDocs } from '../../domain/docIndex'
import { listDocs, patchDoc, readMissing, renameDoc } from '../../domain/docs'
import { tripProgram } from '../../domain/program'
import { bytes } from '../../lib/format'
import { PdfViewer } from '../../ui/PdfViewer'
import { ProjectChoices } from '../../ui/ProjectChoices'
import { ProjectSelect } from '../../ui/ProjectSelect'
import { Button, GroupTitle, Header } from '../../ui/primitives'
import { RichText } from '../../ui/RichText'
import { useToast } from '../../ui/Toast'
import { useJarvisToast } from '../jarvis/JarvisBar'
import { openJarvis } from '../jarvis/JarvisChat'
import { clock } from './DocumentsView'
import { DocActions, DocBadge, DocThumb } from './DocParts'
import { ShiftCards } from './TicketCards'
import { ymd } from './ymd'

export function DocView({ id, page }: { id: string; page?: number }) {
  const { pop, push } = useNav()
  const now = useNow()
  const toast = useToast()
  const show = useJarvisToast()
  const today = ymd(now)
  const doc = useLiveQuery(async () => (await listDocs(new Date())).find((d) => d.id === id) ?? null, [id, today])
  const projects = useLiveQuery(() => db.projects.orderBy('order').filter((p) => !p.deletedAt).toArray(), [], [])
  const trip = doc?.trip
  const tasks = useLiveQuery(async () => {
    if (!doc) return []
    const ids = new Set([...Object.values(doc.trip?.tasks ?? {}), ...(doc.taskId ? [doc.taskId] : [])])
    return db.tasks.filter((t) => !t.deletedAt && t.status !== 'done' && t.status !== 'ghost' && (ids.has(t.id) || Boolean(!doc.trip && ((doc.noteId && t.sourceNoteId === doc.noteId) || t.details?.includes(`Document : ${doc.title}`))))).toArray()
  }, [doc?.id, doc?.title, doc?.noteId, doc?.trip?.importedAt], [])
  // V0.64 : sans projet évident, les projets possibles sont à un toucher
  const homeless = Boolean(doc?.own && !doc.projectId)
  const choices = useLiveQuery(async () => (doc && homeless ? (await projectForDoc({ title: doc.title, type: doc.type, dates: doc.dates, text: (await db.attachments.get(id))?.text })).choices : []), [id, homeless, doc?.title, doc?.type], [])
  const [reading, setReading] = useState<{ id: string; find?: string; page?: number } | null>(page ? { id, page } : null)
  const index = useLiveQuery(() => indexStatus(id), [id], null)
  const [busy, setBusy] = useState(false)
  const [past, setPast] = useState(false)
  const [open, setOpen] = useState<string | null>(today)
  const [name, setName] = useState('')
  useEffect(() => { void readMissing(new Date(), [id]).then(refreshDocs).catch(() => {}) }, [id])
  useEffect(() => { setName(doc?.title ?? '') }, [doc?.title])

  if (doc === undefined) return <Header title="" kicker="Document" onBack={pop} />
  if (!doc) return <Header title="Document introuvable" kicker="Document" onBack={pop} />

  const project = projects.find((p) => p.id === doc.projectId)
  const upcoming = doc.dates.filter((d) => d.day >= today)
  const days = trip?.days ?? []
  const shownDays = past ? days : days.filter((d) => d.date >= today)
  const old = trip?.old ?? []
  const apply = async (patch: Parameters<typeof patchDoc>[1], said: string) => toast.show(said, { undo: await patchDoc(id, patch) })
  const agenda = async () => {
    setBusy(true)
    try {
      const [{ journaled }, { docProposal }] = await Promise.all([import('../../domain/jarvis/run'), import('../../domain/jarvis/docCommands')])
      const r = await journaled(`Agenda et tâches de « ${doc.title} »`, { source: 'app' }, () => docProposal(id))
      if (r.clarify) openJarvis()
      else toast.show(r.message)
    } finally { setBusy(false) }
  }
  const summarize = async () => {
    setBusy(true)
    try { show(await (await import('../../domain/jarvis/docCommands')).summarizeDoc(id)) } finally { setBusy(false) }
  }
  const readImage = async () => {
    setBusy(true)
    try { show(await (await import('../../domain/jarvis/docCommands')).readImageDoc(id)) } finally { setBusy(false) }
  }
  const rename = async () => {
    const t = name.trim()
    if (!t || t === doc.title) { setName(doc.title); return }
    toast.show(`Renommé « ${t} »`, { undo: await renameDoc(doc, t) })
  }
  const remove = async () => {
    const n = doc.noteId ? await db.notes.get(doc.noteId) : undefined
    if (!n) return
    const undo = doc.own ? await deleteNote(n.id) : (await (await import('../../domain/docPdf')).detachFromNote(n.id, id)).undo
    pop()
    toast.show('Document supprimé', { undo })
  }

  return (
    <>
      <Header title="" kicker={docType(doc.type).label} onBack={pop} />
      <div className="px-4 pb-28">
        <div className="flex items-center gap-3.5 px-1">
          <DocThumb type={doc.type} size={48} />
          <div className="min-w-0 flex-1">
            {trip
              ? <h1 className="text-[24px] leading-tight font-bold tracking-tight">{doc.title}</h1>
              : <input className="w-full bg-transparent text-[22px] leading-tight font-bold tracking-tight outline-none" aria-label="Nom du document" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => void rename()} enterKeyHint="done" onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />}
            <p className="num mt-0.5 text-[13px] text-ink-3">{[trip?.version ? `v${trip.version}` : '', trip ? `${days.length} jours` : '', bytes(doc.bytes), project?.name ?? 'Sans projet'].filter(Boolean).join(' · ')}</p>
          </div>
          <DocBadge badge={doc.badge} />
        </div>
        {doc.card.mail && <p className="mt-2 px-1 text-[13px] text-ink-3">✉️ Reçu par e-mail le {format(new Date(doc.card.mail.at), 'd MMM', { locale: fr })}{doc.card.mail.from ? `, de ${doc.card.mail.from}` : ''} · {doc.card.mail.subject}</p>}
        {index && index.n > 0 && <p className="num mt-2 px-1 text-[13px] text-ink-3">{indexLine(index)}</p>}
        {homeless && choices.length > 0 && (
          <div className="card mt-3 p-3.5">
            <p className="mb-2 text-[14.5px] font-semibold">Dans quel projet ?</p>
            <ProjectChoices choices={choices} projects={projects} onPick={(pid, n) => void setNoteMeta(doc.noteId!, { projectId: pid }).then(() => toast.show(`Rangé dans ${n}`, { action: { label: 'Annuler', run: () => void setNoteMeta(doc.noteId!, { projectId: null }) } }))} />
          </div>
        )}
        <DocActions doc={doc} onOpen={() => setReading({ id })} />
        <ShiftCards docId={trip ? undefined : id} tripKey={trip?.key} now={now} />
        {(trip ? days.some((d) => d.date >= today) : upcoming.length > 0) && <Button className="mt-2 w-full text-[14.5px]" disabled={busy} onClick={() => void agenda()}>{trip ? 'Ajouter trajets et réservations à l’agenda' : 'Ajouter ses dates à l’agenda'}</Button>}

        {doc.card.image && doc.card.scan && !doc.card.locked && (
          <div className="card mt-3 p-3.5">
            <p className="text-[14.5px] text-ink-2">C’est une image. Jarvis peut la lire pour remplir sa fiche (dates, heures, référence) et la rendre trouvable par la recherche.</p>
            <Button variant="tinted" className="mt-2.5 w-full text-[14.5px]" disabled={busy} onClick={() => void readImage()}>{busy ? 'Lecture…' : '✨ Lire cette image'}</Button>
          </div>
        )}
        {doc.card.scan && !doc.card.image && <p className="card mt-3 p-3.5 text-[14.5px] text-ink-2">Ce PDF est un scan, sans texte lisible. Dis ce qu’il contient à Jarvis (« l’échéance est le 12 janvier ») et sa fiche se complète.</p>}

        {!trip && (doc.amount || doc.ref || doc.dates.length > 0) && (
          <div className="card mt-3 p-3.5">
            {doc.amount && <div className="flex justify-between gap-3 text-[15px]"><span className="text-ink-2">Montant</span><b className="num">{doc.amount}</b></div>}
            {doc.ref && <div className="mt-1 flex justify-between gap-3 text-[15px]"><span className="text-ink-2">Référence</span><span className="num min-w-0 truncate select-all">{doc.ref}</span></div>}
            {doc.dates.length > 0 && (
              <ul className={`space-y-1.5 ${doc.amount || doc.ref ? 'mt-2.5 border-t border-line pt-2.5' : ''}`} aria-label="Dates du document">
                {(past ? doc.dates : upcoming.length ? upcoming : doc.dates.slice(-3)).slice(0, 12).map((d, i) => (
                  <li key={i} className={`flex gap-3 text-[14.5px] ${d.day < today ? 'text-ink-3' : ''}`}>
                    <span className="num w-24 shrink-0 font-semibold">{format(new Date(`${d.day}T12:00`), 'EEE d MMM', { locale: fr })}{d.time && <span className="block text-[12.5px] font-normal text-ink-3">{d.time.replace(':', 'h')}{d.end ? ` à ${d.end.replace(':', 'h')}` : ''}</span>}</span>
                    <span className="min-w-0 flex-1">{d.text}{d.deadline && <span className="text-[12.5px] text-ink-3"> · date limite</span>}</span>
                  </li>
                ))}
              </ul>
            )}
            {(doc.type === 'invoice' || doc.dates.some((d) => d.deadline)) && (
              <Button variant={doc.card.done ? 'soft' : 'tinted'} className="mt-3 w-full" onClick={() => void apply({ done: !doc.card.done }, doc.card.done ? 'De nouveau à faire' : doc.type === 'invoice' ? 'Facture payée' : 'Document traité')}>
                {doc.card.done ? (doc.type === 'invoice' ? 'Payée ✓ · remettre à payer' : 'Traité ✓ · remettre à faire') : doc.type === 'invoice' ? 'Marquer payée' : 'Marquer traité'}
              </Button>
            )}
          </div>
        )}

        {doc.card.summary
          ? <><GroupTitle>Résumé</GroupTitle><div className="card p-3.5 text-[14.5px]"><RichText text={doc.card.summary} /></div></>
          : !doc.card.scan && !doc.card.locked && <Button variant="ghost" className="mt-1 !px-1 text-[14.5px]" disabled={busy} onClick={() => void summarize()}>{busy ? 'Un instant…' : '✨ Résumer ce document'}</Button>}

        {trip?.diff && trip.diff.lines.length > 0 && (
          <div className="card mt-3 p-3.5">
            <h2 className="kicker">Ce qui change{trip.diff.from ? ` depuis la v${trip.diff.from}` : ''}</h2>
            <ul className="mt-1.5 space-y-1 text-[14.5px]">{trip.diff.lines.slice(0, 8).map((l) => <li key={l}>{l}</li>)}</ul>
            {trip.diff.lines.length > 8 && <details className="mt-1 text-[14.5px]"><summary className="cursor-pointer text-accent">{trip.diff.lines.length - 8} de plus</summary><ul className="mt-1 space-y-1">{trip.diff.lines.slice(8).map((l) => <li key={l}>{l}</li>)}</ul></details>}
          </div>
        )}

        {trip && days.length > 0 && (
          <>
            <div className="flex items-baseline justify-between pr-1"><GroupTitle>Jour par jour</GroupTitle>{days.some((d) => d.date < today) && <button className="tap text-[13.5px] text-accent" onClick={() => setPast(!past)}>{past ? 'Masquer les jours passés' : 'Jours passés'}</button>}</div>
            <div className="card divide-y divide-line overflow-hidden">
              {shownDays.length === 0 && <p className="p-3.5 text-[14.5px] text-ink-3">Ce voyage est terminé.</p>}
              {shownDays.map((d) => {
                const on = open === d.date
                const items = on ? tripProgram(trip, d.date) : []
                return (
                  <div key={d.date} className={d.date === today ? 'bg-accent/8' : ''}>
                    <button className="flex w-full items-center gap-3 px-3.5 py-3 text-left active:opacity-70" aria-expanded={on} onClick={() => setOpen(on ? null : d.date)}>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[15.5px] font-semibold">{cap(format(new Date(`${d.date}T12:00`), 'EEE d', { locale: fr }))} · {d.title}</span>
                        {(d.place || d.sleep) && <span className="block truncate text-[13px] text-ink-3">{[d.place, d.sleep ? `nuit : ${d.sleep}` : ''].filter(Boolean).join(' · ')}</span>}
                      </span>
                      {d.date === today ? <span className="text-[13px] font-semibold text-accent">aujourd’hui</span> : <span aria-hidden className={`text-ink-3 transition-transform ${on ? 'rotate-90' : ''}`}>›</span>}
                    </button>
                    {on && (
                      <div className="px-3.5 pb-3">
                        {items.length === 0 && <p className="text-[14px] text-ink-3">Pas d’horaire dans le carnet pour ce jour.</p>}
                        <ul className="space-y-1.5">
                          {items.map((p) => (
                            <li key={p.id} className="flex gap-3 text-[14.5px]">
                              <span className="num w-14 shrink-0 font-semibold">{clock(p.start)}<span className="block text-[12.5px] font-normal text-ink-3">{clock(p.end)}</span></span>
                              <span className={`min-w-0 flex-1 ${p.kind === 'free' ? 'text-ink-3' : ''}`}>{p.title}{p.kind === 'fixed' && <span className="text-[12.5px] text-ink-3"> · fixe</span>}{p.edited && <span className="text-[12.5px] text-accent"> · modifié par toi</span>}</span>
                            </li>
                          ))}
                        </ul>
                        <button className="tap mt-1 text-[14px] text-accent" onClick={() => setReading({ id, find: d.label })}>Lire ce jour dans le PDF</button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <p className="mt-1.5 px-1 text-[12.5px] text-ink-3">Pour changer un horaire, dis-le à Jarvis : « le massage est à 20h », « enlève la visite du temple ».</p>
          </>
        )}

        {tasks.length > 0 && (
          <>
            <GroupTitle>Tâches liées</GroupTitle>
            <div className="card divide-y divide-line overflow-hidden">
              {tasks.map((t) => <button key={t.id} className="block w-full px-3.5 py-3 text-left text-[15px] active:opacity-70" onClick={() => push({ kind: 'task', id: t.id })}>{t.title}</button>)}
            </div>
          </>
        )}

        <GroupTitle>Rangement</GroupTitle>
        <div className="card space-y-3 p-3.5">
          {!trip && (
            <label className="flex items-center gap-3">
              <span className="w-16 shrink-0 text-[14px] text-ink-2">Type</span>
              <select className="field" value={doc.type} onChange={(e) => void apply({ type: e.target.value as DocType }, `Classé en ${docType(e.target.value as DocType).label.toLowerCase()}`)}>
                {DOC_TYPES.filter((t) => t.type !== 'trip').map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
              </select>
            </label>
          )}
          {!trip && doc.own && (
            <label className="flex items-center gap-3">
              <span className="w-16 shrink-0 text-[14px] text-ink-2">Projet</span>
              <ProjectSelect projects={projects} value={doc.projectId} onChange={(pid) => setNoteMeta(doc.noteId!, { projectId: pid ?? null })} />
            </label>
          )}
          <label className="flex items-center gap-3">
            <span className="min-w-0 flex-1 text-[14.5px]">Verrouiller<span className="block text-[12.5px] text-ink-3">L’IA ne lit pas ce document. Il reste lisible ici, et ses dates sont lues sur l’iPhone.</span></span>
            <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={Boolean(doc.card.locked)} onChange={(e) => void apply({ locked: e.target.checked }, e.target.checked ? 'Document verrouillé : l’IA ne le lira pas' : 'L’IA peut de nouveau lire ce document')} />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {project && <Button className="text-[14px]" onClick={() => push({ kind: 'project', id: project.id })}>Ouvrir le projet</Button>}
          {doc.noteId && <Button className="text-[14px]" onClick={() => push({ kind: 'note', id: doc.noteId! })}>{trip ? 'Notes du carnet' : doc.own ? 'Écrire une note' : 'Voir la note'}</Button>}
          {doc.taskId && <Button className="text-[14px]" onClick={() => push({ kind: 'task', id: doc.taskId! })}>Voir la tâche</Button>}
          {!trip && doc.noteId && <Button variant="ghost" className="!text-[#ff3b30] text-[14px]" onClick={() => void remove()}>Supprimer</Button>}
        </div>
        {old.length > 0 && <p className="mt-4 px-1 text-[13.5px] text-ink-3">Anciennes versions : {old.map((o, i) => <button key={o.pdfId} className="tap px-1.5 text-accent" onClick={() => setReading({ id: o.pdfId })}>{o.version ? `v${o.version}` : `n° ${i + 1}`}</button>)}</p>}
      </div>
      {reading && <PdfViewer attachmentId={reading.id} title={doc.title} find={reading.find} page={reading.page} onClose={() => setReading(null)} />}
    </>
  )
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1)

/** « 38 pages, 142 passages : Jarvis cherche dedans. » */
function indexLine(x: { n: number; pages?: number; sense: number; locked: boolean }): string {
  const size = `${x.pages ? `${x.pages} page${x.pages > 1 ? 's' : ''}, ` : ''}${x.n} passage${x.n > 1 ? 's' : ''}`
  if (x.locked) return `🔎 ${size} : trouvables par toi, pas par l’IA`
  return `🔎 ${size} : Jarvis cherche dedans${x.sense && x.sense < x.n ? ` (par le sens : ${Math.round((100 * x.sense) / x.n)} %)` : x.sense ? ', par les mots et par le sens' : ', par les mots'}`
}
