import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Header, Button, SectionTitle } from '../../ui/primitives'
import { AttachmentView } from '../../ui/Attachment'
import { useNav } from '../../app/nav'
import { Related } from '../../ui/Related'
import { useToast } from '../../ui/Toast'
import { createTaskFromNote, deleteNote, dismissNoteAction, noteOpened, pendingNoteActions, saveNote, setNoteMeta } from '../../domain/actions'
import { relDay } from '../../lib/format'
import { TagInput } from '../../ui/TagInput'
import { uid } from '../../lib/ids'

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
        {note && <Related type="note" id={id} onNavigate={() => void flush()} />}
        {note && note.keywords.length > 0 && <p className="mt-4 text-[12px] text-ink-3">Mots-clés : {note.keywords.join(', ')}</p>}
      </div>
    </>
  )
}
