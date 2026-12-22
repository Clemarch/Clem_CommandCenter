/**
 * Documents (V0.52), à côté des notes : tous les PDF, de tout sujet, avec leur fiche.
 * En tête, ce qui sert maintenant (voyage en cours, échéance ou billet dans les 7 jours) ; ensuite, rangés par projet.
 */
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNow } from '../../app/lifecycle'
import { useNav } from '../../app/nav'
import { db } from '../../db/schema'
import { DOC_TYPES, docType, type DocType } from '../../domain/docRead'
import { docLine, listDocs, usefulNow, type DocEntry } from '../../domain/docs'
import { tripProgram } from '../../domain/program'
import { normalizePhrase } from '../../lib/text'
import { IconPlus, IconSearch } from '../../ui/icons'
import { PdfViewer } from '../../ui/PdfViewer'
import { Button, Empty, Header } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'
import { useJarvisToast } from '../jarvis/JarvisBar'
import { openJarvis } from '../jarvis/JarvisChat'
import { projectColor } from '../projectColor'
import { DocBadge, DocThumb } from './DocParts'
import { ymd } from './ymd'

export function DocumentsView({ tabs, initial = '' }: { tabs: ReactNode; initial?: string }) {
  const { push } = useNav()
  const now = useNow()
  const toast = useToast()
  const show = useJarvisToast()
  const [q, setQ] = useState(initial)
  const [type, setType] = useState<DocType | null>(null)
  const [reading, setReading] = useState<DocEntry | null>(null)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const today = ymd(now)
  const docs = useLiveQuery(() => listDocs(new Date()), [today])
  const projects = useLiveQuery(() => db.projects.orderBy('order').filter((p) => !p.deletedAt).toArray(), [], [])
  const searching = q.trim().length > 1
  // Le texte des PDF n'est lu que pendant une recherche
  const hays = useLiveQuery(async () => {
    if (!searching || !docs) return null
    const atts = await db.attachments.bulkGet(docs.map((d) => d.id))
    return new Map(docs.map((d, i) => [d.id, normalizePhrase(`${d.title} ${docType(d.type).label} ${atts[i]?.name ?? ''} ${atts[i]?.text ?? ''}`)]))
  }, [searching, docs], null)

  const types = useMemo(() => DOC_TYPES.filter((t) => docs?.some((d) => d.type === t.type)), [docs])
  const active = type && types.some((t) => t.type === type) ? type : null
  const shown = useMemo(() => {
    const words = normalizePhrase(q).split(' ').filter(Boolean)
    return (docs ?? []).filter((d) => (!active || d.type === active) && (!searching || !hays || words.every((w) => hays.get(d.id)?.includes(w))))
  }, [docs, active, q, searching, hays])
  const useful = searching ? [] : shown.filter((d) => usefulNow(d, now)).sort((a, b) => Number(Boolean(b.trip)) - Number(Boolean(a.trip)) || (a.next?.day ?? '').localeCompare(b.next?.day ?? '')).slice(0, 3)
  const rest = shown.filter((d) => !useful.includes(d))
  const groups = [
    ...projects.filter((p) => rest.some((d) => d.projectId === p.id)).map((p) => ({ key: p.id, title: `${p.emoji ? `${p.emoji} ` : ''}${p.name}`, color: projectColor(p.id), docs: rest.filter((d) => d.projectId === p.id) })),
    { key: 'none', title: 'Sans projet', color: undefined, docs: rest.filter((d) => !projects.some((p) => p.id === d.projectId)) },
  ].filter((g) => g.docs.length)

  const add = async (f?: File) => {
    if (input.current) input.current.value = ''
    if (!f) return
    setBusy(true)
    try {
      const { addPdf } = await import('../../domain/jarvis/docCommands')
      const r = await addPdf(f, f.name)
      if (r.clarify) openJarvis()
      else {
        show(r)
        if (r.ok && r.screen) push(r.screen)
      }
    } catch (e) { toast.show(e instanceof Error ? e.message : 'PDF illisible') } finally { setBusy(false) }
  }
  const ask = (d: DocEntry) => openJarvis({ keyboard: true, ...(d.noteId ? { page: { type: 'note', id: d.noteId } } : d.taskId ? { page: { type: 'task', id: d.taskId } } : {}) })

  return (
    <>
      <Header title="Documents" kicker={docs ? `${docs.length} document${docs.length > 1 ? 's' : ''}` : ' '} right={<button className="tap flex items-center gap-1 px-2 text-[15px] font-semibold text-accent disabled:opacity-40" disabled={busy} onClick={() => input.current?.click()} aria-label="Ajouter un PDF"><IconPlus width={18} height={18} />{busy ? 'Lecture…' : 'PDF'}</button>} />
      <input ref={input} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => void add(e.target.files?.[0])} />
      <div className="px-4 pb-28">
        {tabs}
        {(docs?.length ?? 0) > 0 && (
          <label className="relative block">
            <IconSearch className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" width={18} height={18} />
            <input type="search" className="field !pl-9" placeholder="Rechercher dans les documents" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
        )}
        {types.length > 1 && (
          <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label="Type de document">
            {[{ type: null, many: 'Tous' }, ...types].map((t) => (
              <button key={t.type ?? 'all'} aria-pressed={active === t.type} onClick={() => setType(t.type)} className={`shrink-0 rounded-full px-3 py-1.5 text-[13.5px] ${active === t.type ? 'bg-accent text-accent-ink' : 'bg-bg-3 text-ink-2'}`}>{t.many}</button>
            ))}
          </div>
        )}
        {docs?.length === 0 && (
          <div className="card mt-3 p-4">
            <p className="text-[15px]">Tes PDF se rangent ici : itinéraires, billets, factures, contrats, notices, plannings. Le Cockpit en lit les dates et les montants sur l’iPhone.</p>
            <Button variant="primary" className="mt-3 w-full" disabled={busy} onClick={() => input.current?.click()}>Ajouter un PDF</Button>
          </div>
        )}
        {(docs?.length ?? 0) > 0 && shown.length === 0 && <Empty>Aucun document ne correspond.</Empty>}

        {useful.length > 0 && (
          <section className="mt-4" aria-label="Utile maintenant">
            <h2 className="kicker mb-1.5 px-1">Utile maintenant</h2>
            <div className="space-y-2">
              {useful.map((d) => {
                const day = d.trip?.days?.find((x) => x.date === today)
                const moments = d.trip ? tripProgram(d.trip, today).filter((p) => p.end > now.getHours() * 60 + now.getMinutes() && p.kind !== 'free') : []
                return (
                  <div key={d.id} className="card p-3.5">
                    <button className="flex w-full items-start gap-3 text-left active:opacity-70" onClick={() => push({ kind: 'doc', id: d.id })}>
                      <DocThumb type={d.type} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[16px] font-semibold">{d.title}</span>
                        <span className="num block text-[13px] text-ink-3">{docType(d.type).label} · {docLine(d)}</span>
                      </span>
                      <DocBadge badge={d.badge} />
                    </button>
                    {day && (moments.length ? (
                      <ul className="mt-2.5 space-y-0.5 text-[14.5px]" aria-label="À suivre aujourd’hui">
                        {moments.slice(0, 2).map((p) => <li key={p.id} className="flex gap-2.5"><span className="num w-12 shrink-0 text-ink-2">{clock(p.start)}</span><span className="line-clamp-2 min-w-0 flex-1">{p.title}</span></li>)}
                      </ul>
                    ) : <p className="mt-2.5 line-clamp-2 text-[14.5px]">{day.title}</p>)}
                    {!d.trip && d.next && <p className="mt-2 line-clamp-2 text-[14.5px]">{d.next.text}</p>}
                    <div className="mt-3 flex gap-2">
                      <Button variant="primary" className="flex-1 !px-2 !py-2 text-[14.5px]" onClick={() => push({ kind: 'doc', id: d.id })}>{d.trip ? 'Aujourd’hui' : 'Fiche'}</Button>
                      <Button className="flex-1 !px-2 !py-2 text-[14.5px]" onClick={() => setReading(d)}>Lire</Button>
                      <Button className="flex-1 !px-2 !py-2 text-[14.5px]" onClick={() => ask(d)}>Demander</Button>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )}
        {groups.map((g) => (
          <section key={g.key} className="mt-4" aria-label={g.title}>
            <h2 className={g.color ? 'mb-1.5 px-1 text-[15px] font-semibold' : 'kicker mb-1.5 px-1'} style={g.color ? { color: g.color } : undefined}>{g.title}</h2>
            <div className="card divide-y divide-line overflow-hidden">
              {g.docs.map((d) => (
                <button key={d.id} className="flex w-full items-center gap-3 px-3.5 py-3 text-left active:opacity-70" onClick={() => push({ kind: 'doc', id: d.id })}>
                  <DocThumb type={d.type} size={38} />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 block text-[15.5px] font-semibold">{d.title}</span>
                    <span className="num block truncate text-[13px] text-ink-3">{docLine(d)}</span>
                  </span>
                  <DocBadge badge={d.badge} />
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
      {reading && <PdfViewer attachmentId={reading.id} title={reading.title} find={reading.trip?.days?.find((x) => x.date === today)?.label} onClose={() => setReading(null)} />}
    </>
  )
}

export const clock = (m: number) => `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`
