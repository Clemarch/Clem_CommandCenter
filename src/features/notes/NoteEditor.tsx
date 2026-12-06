import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { NoteLink } from '../../db/types'
import { Header, Button, SectionTitle } from '../../ui/primitives'
import { AttachmentView } from '../../ui/Attachment'
import { useNav, type Screen } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { createTaskFromNote, deleteNote, dismissNoteAction, noteOpened, pendingNoteActions, saveNote, setNoteMeta } from '../../domain/actions'
import { relDay } from '../../lib/format'
import { TagInput } from '../../ui/TagInput'
import { uid } from '../../lib/ids'

interface Resolved { key: string; label: string; kind: string; screen?: Screen; reason: string }

async function resolveLinks(links: NoteLink[]): Promise<Resolved[]> {
  const out: Resolved[] = []
  for (const l of links) {
    if (l.toType === 'note') { const n = await db.notes.get(l.toId); if (n && !n.deletedAt) out.push({ key: l.id, label: n.title || n.body.slice(0, 40), kind: 'Note', screen: { kind: 'note', id: n.id }, reason: l.reason }) }
    if (l.toType === 'task') { const t = await db.tasks.get(l.toId); if (t && !t.deletedAt) out.push({ key: l.id, label: t.title, kind: 'Tâche', screen: { kind: 'task', id: t.id }, reason: l.reason }) }
    if (l.toType === 'list') { const x = await db.lists.get(l.toId); if (x) out.push({ key: l.id, label: x.name, kind: 'Liste', screen: { kind: 'list', id: x.id }, reason: l.reason }) }
    if (l.toType === 'listItem') { const x = await db.listItems.get(l.toId); if (x && !x.deletedAt) out.push({ key: l.id, label: x.text, kind: 'Élément', screen: { kind: 'list', id: x.listId }, reason: l.reason }) }
    if (l.toType === 'resolution') { const x = await db.resolutions.get(l.toId); if (x) out.push({ key: l.id, label: x.name, kind: 'Suivi', reason: l.reason }) }
    if (l.toType === 'project') { const x = await db.projects.get(l.toId); if (x && !x.deletedAt) out.push({ key: l.id, label: x.name, kind: 'Projet', screen: { kind: 'project', id: x.id }, reason: l.reason }) }
  }
  return out
}

export function NoteEditor({ id: initialId, projectId }: { id?: string; projectId?: string }) {
  const { pop, push } = useNav()
  const toast = useToast()
  const [id] = useState(() => initialId ?? uid())
  const note = useLiveQuery(() => db.notes.get(id), [id])
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const projects = useLiveQuery(() => db.projects.orderBy('order').filter((p) => !p.deletedAt).toArray(), [], [])
  const loaded = useRef(false)
  const counted = useRef(false)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (note && !counted.current) { counted.current = true; void noteOpened(note.id) }
    if (note && !loaded.current) { setTitle(note.title); setBody(note.body); loaded.current = true }
  }, [note])

  // Sauvegarde automatique (débounce 600 ms) + recalcul des liens
  useEffect(() => {
    if (!loaded.current && !title && !body) return
    if (note && note.title === title && note.body === body) return
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => { if (title.trim() || body.trim()) { loaded.current = true; saveNote({ id, title, body, projectId }) } }, 600)
    return () => window.clearTimeout(timer.current)
  }, [title, body, id, note])

  const outgoing = useLiveQuery(async () => resolveLinks(await db.noteLinks.where('fromId').equals(id).toArray()), [id, note?.updatedAt], [])
  const incoming = useLiveQuery(async () => {
    const ls = await db.noteLinks.where('[toType+toId]').equals(['note', id]).toArray()
    const out: Resolved[] = []
    for (const l of ls) {
      if (outgoing.some((o) => o.screen && 'id' in o.screen && o.screen.id === l.fromId)) continue
      const n = await db.notes.get(l.fromId)
      if (n && !n.deletedAt) out.push({ key: l.id, label: n.title || n.body.slice(0, 40), kind: 'Note', screen: { kind: 'note', id: n.id }, reason: 'la cite' })
    }
    return out
  }, [id, outgoing], [])
  const related = [...outgoing, ...incoming]
  const actions = useLiveQuery(() => pendingNoteActions(id), [id, note?.body, note?.dismissedActions?.length], [])

  const flush = async () => {
    window.clearTimeout(timer.current)
    if ((title.trim() || body.trim()) && (!note || note.title !== title || note.body !== body)) await saveNote({ id, title, body, projectId })
  }

  return (
    <>
      <Header title="" kicker="Note" onBack={async () => { await flush(); pop() }} right={note && <Button variant="ghost" className="!text-[#ff3b30]" onClick={async () => { const undo = await deleteNote(id); pop(); toast.show('Note supprimée', { undo }) }}>Supprimer</Button>} />
      <div className="px-4">
        <input className="w-full bg-transparent text-[24px] font-semibold tracking-tight outline-none placeholder:text-ink-3" placeholder="Titre" value={title} onChange={(e) => setTitle(e.target.value)} />
        <textarea className="mt-2 min-h-[40dvh] w-full resize-none bg-transparent text-[16.5px] leading-relaxed outline-none placeholder:text-ink-3" placeholder="Écris librement. Les liens se font tout seuls." value={body} onChange={(e) => setBody(e.target.value)} onBlur={flush} />
        {note && (
          <div className="card mt-3 space-y-3 p-3">
            <label className="flex items-center gap-3">
              <span className="w-16 shrink-0 text-[14px] text-ink-2">Projet</span>
              <select className="field" value={note.projectId ?? ''} onChange={(e) => setNoteMeta(id, { projectId: e.target.value || null })}>
                <option value="">Aucun</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.emoji ? `${p.emoji} ` : ''}{p.name}</option>)}
              </select>
            </label>
            <div className="flex items-start gap-3">
              <span className="w-16 shrink-0 pt-2.5 text-[14px] text-ink-2">Tags</span>
              <TagInput tags={note.tags} onChange={(t) => setNoteMeta(id, { tags: t })} onTag={(t) => push({ kind: 'search', q: `#${t}` })} placeholder="#idée #santé (ou #tag dans le texte)" />
            </div>
          </div>
        )}
        {actions.length > 0 && (
          <>
            <SectionTitle count={actions.length}>À faire repéré dans la note</SectionTitle>
            <div className="card divide-y divide-line">
              {actions.map((a) => (
                <div key={a.key} className="flex items-center gap-2 px-4 py-2.5">
                  <span className="min-w-0 flex-1 text-[15px]">{a.title}{(a.dueAt || a.hardDeadline) && <span className="num text-[12.5px] text-ink-3"> · {a.hardDeadline ? `avant ${relDay(a.hardDeadline)}` : relDay(a.dueAt!)}</span>}</span>
                  <button className="tap -my-2 shrink-0 text-[12.5px] text-ink-3" onClick={() => dismissNoteAction(id, a.key)}>Ignorer</button>
                  <Button variant="tinted" className="shrink-0 !px-3 !py-1.5 text-[13.5px]" onClick={async () => { await flush(); const r = await createTaskFromNote(id, a); toast.show(`Tâche créée : ${a.title}`, { undo: r.undo }) }}>Créer la tâche</Button>
                </div>
              ))}
            </div>
          </>
        )}
        {note?.attachmentIds.map((a) => <div key={a} className="mt-2"><AttachmentView id={a} /></div>)}
        {related.length > 0 && (
          <>
            <SectionTitle count={related.length}>Liée à</SectionTitle>
            <div className="flex flex-wrap gap-2">
              {related.map((r) => (
                <button key={r.key} disabled={!r.screen} onClick={async () => { await flush(); if (r.screen) push(r.screen) }} className="rounded-full border border-line bg-bg-2 px-3 py-1.5 text-left text-[13.5px]" title={r.reason}>
                  <span className="text-ink-3">{r.kind} · </span>{r.label}
                </button>
              ))}
            </div>
          </>
        )}
        {note && note.keywords.length > 0 && <p className="mt-4 text-[12px] text-ink-3">Mots-clés : {note.keywords.join(', ')}</p>}
      </div>
    </>
  )
}
