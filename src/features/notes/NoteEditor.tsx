import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Header, Button, SectionTitle } from '../../ui/primitives'
import { AttachmentView, PdfCard } from '../../ui/Attachment'
import { PdfViewer } from '../../ui/PdfViewer'
import { useNav } from '../../app/nav'
import { Related } from '../../ui/Related'
import { useToast } from '../../ui/Toast'
import { createTaskFromNote, deleteNote, dismissNoteAction, noteOpened, pendingNoteActions, saveNote, setNoteMeta } from '../../domain/actions'
import { relDay } from '../../lib/format'
import { TagInput } from '../../ui/TagInput'
import { uid } from '../../lib/ids'
import { RichText } from '../../ui/RichText'
import { toggleCheckAt } from '../../lib/markdown'
import { applyFormat, continueList, type Edit } from '../../lib/mdEdit'
import { FormatBar } from './FormatBar'
import { ProjectSelect } from '../../ui/ProjectSelect'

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
  // Lecture (mise en forme) ou écriture (texte + barre de mise en forme)
  const [editing, setEditing] = useState(!initialId)
  const [focused, setFocused] = useState(false)
  const ta = useRef<HTMLTextAreaElement>(null)
  const pendingSel = useRef<[number, number] | null>(null)
  // V0.23 : PDF joints, lus dans l'app
  const pdfInput = useRef<HTMLInputElement>(null)
  const [pdfOpen, setPdfOpen] = useState<string | null>(null)
  const pdfIds = useLiveQuery(async () => new Set(((await db.attachments.bulkGet(note?.attachmentIds ?? [])).filter((a) => a?.mime.includes('pdf')) as Array<{ id: string }>).map((a) => a.id)), [note?.attachmentIds.join(',')], new Set<string>())

  useEffect(() => {
    if (note && !counted.current) { counted.current = true; void noteOpened(note.id) }
    if (note && !loaded.current) { setTitle(note.title); setBody(note.body); if (!note.body.trim()) setEditing(true); loaded.current = true }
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

  // Hauteur du texte = son contenu (la page défile, pas la zone de texte) ; sélection après une action de la barre
  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    // V0.21 : « height: auto » raccourcit la page un instant et le navigateur remontait tout en haut
    // (à chaque retour à la ligne ou mise en forme) : on garde la position de défilement
    const y = window.scrollY
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
    if (window.scrollY !== y) window.scrollTo(0, y)
    if (pendingSel.current) { el.setSelectionRange(...pendingSel.current); pendingSel.current = null }
  }, [body, editing])

  const apply = (e: Edit) => { pendingSel.current = [e.start, e.end]; setBody(e.value) }

  /** Passe en écriture, curseur au début de la ligne touchée. */
  const editAt = (line?: number) => {
    const pos = line === undefined ? body.length : body.split('\n').slice(0, line).reduce((n, l) => n + l.length + 1, 0)
    pendingSel.current = [pos, pos]
    // rendu synchrone puis focus dans le même geste : sinon iOS n'ouvre pas le clavier
    flushSync(() => setEditing(true))
    ta.current?.focus()
    ta.current?.setSelectionRange(pos, pos)
  }

  const [formatting, setFormatting] = useState(false)
  /** Titres, gras, listes… par l'IA (ou en local hors ligne), avec Annuler. */
  const formatNow = async () => {
    setFormatting(true)
    try {
      await flush()
      const { execute } = await import('../../domain/jarvis/run')
      const r = await execute({ kind: 'formatNotes', noteIds: [id] })
      const fresh = await db.notes.get(id)
      if (fresh) setBody(fresh.body)
      toast.show(r.message, r.undo ? { undo: async () => { await r.undo!(); const n = await db.notes.get(id); if (n) setBody(n.body) } } : undefined)
    } finally { setFormatting(false) }
  }

  const flush = async () => {
    window.clearTimeout(timer.current)
    if ((title.trim() || body.trim()) && (!note || note.title !== title || note.body !== body)) await saveNote({ id, title, body, projectId })
  }

  return (
    <>
      <Header title="" kicker="Note" onBack={async () => { await flush(); pop() }} right={note && <>{body.trim() && <Button variant="ghost" onClick={async () => { if (editing) { await flush(); setEditing(false) } else editAt() }}>{editing ? 'Aperçu' : 'Modifier'}</Button>}<Button variant="ghost" className="!text-[#ff3b30]" onClick={async () => { const undo = await deleteNote(id); pop(); toast.show('Note supprimée', { undo }) }}>Supprimer</Button></>} />
      <div className="px-4">
        <input className="w-full bg-transparent text-[24px] font-semibold tracking-tight outline-none placeholder:text-ink-3" placeholder="Titre" value={title} onChange={(e) => setTitle(e.target.value)} />
        {editing ? (
          <textarea
            ref={ta}
            className="mt-2 min-h-[40dvh] w-full resize-none overflow-hidden bg-transparent text-[16.5px] leading-relaxed outline-none placeholder:text-ink-3"
            placeholder="Écris librement. Les liens se font tout seuls. # titre, - liste, [ ] case…"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => { setFocused(false); void flush() }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                const el = e.currentTarget
                if (el.selectionStart !== el.selectionEnd) return
                const r = continueList(el.value, el.selectionStart)
                if (r) { e.preventDefault(); apply(r) }
              } else if (e.key === 'Tab') {
                e.preventDefault()
                const el = e.currentTarget
                apply(applyFormat(el.value, el.selectionStart, el.selectionEnd, e.shiftKey ? 'outdent' : 'indent'))
              }
            }}
          />
        ) : (
          <div className="mt-2 min-h-[30dvh] text-[16.5px] leading-relaxed" onClick={(e) => { if (e.target === e.currentTarget) editAt() }}>
            {body.trim() ? <RichText text={body} onCheck={(l) => setBody((b) => toggleCheckAt(b, l))} onEdit={editAt} /> : <p className="text-ink-3" onClick={() => editAt()}>Touche pour écrire…</p>}
          </div>
        )}
        {editing && focused && <FormatBar target={ta} onApply={apply} onDone={() => { ta.current?.blur(); setEditing(false) }} />}
        {note && !editing && body.trim() && (
          <button className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-accent/12 px-3.5 py-2 text-[14px] font-semibold text-accent active:opacity-70 disabled:opacity-50" disabled={formatting} onClick={formatNow}>
            {formatting ? 'Mise en forme…' : '✨ Mettre en forme'}
          </button>
        )}
        {note && (
          <div className="card mt-3 space-y-3 p-3">
            <label className="flex items-center gap-3">
              <span className="w-16 shrink-0 text-[14px] text-ink-2">Projet</span>
              <ProjectSelect projects={projects} value={note.projectId} onChange={(pid) => setNoteMeta(id, { projectId: pid ?? null })} />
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
        {note?.attachmentIds.map((a) => (
          <div key={a} className="mt-2">
            {pdfIds.has(a)
              ? <PdfCard id={a} onOpen={() => setPdfOpen(a)} onRemove={async () => { const { detachFromNote } = await import('../../domain/docPdf'); const r = await detachFromNote(id, a); toast.show('PDF retiré de la note', { undo: r.undo }) }} />
              : <AttachmentView id={a} />}
          </div>
        ))}
        {note && (
          <>
            <Button variant="soft" className="mt-3 w-full" onClick={() => pdfInput.current?.click()}>Joindre un PDF</Button>
            <input ref={pdfInput} type="file" accept="application/pdf,.pdf" hidden onChange={async (e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (!f) return
              try { await flush(); const { attachPdfToNote } = await import('../../domain/docPdf'); const r = await attachPdfToNote(id, f, f.name); toast.show(`PDF joint : ${f.name}`, { undo: r.undo }) } catch (err) { toast.show(err instanceof Error ? err.message : 'PDF impossible à joindre') }
            }} />
          </>
        )}
        {pdfOpen && <PdfViewer attachmentId={pdfOpen} title={title} onClose={() => setPdfOpen(null)} />}
        {note && <Related type="note" id={id} onNavigate={() => void flush()} />}
        {note && note.keywords.length > 0 && <p className="mt-4 text-[12px] text-ink-3">Mots-clés : {note.keywords.join(', ')}</p>}
      </div>
    </>
  )
}
