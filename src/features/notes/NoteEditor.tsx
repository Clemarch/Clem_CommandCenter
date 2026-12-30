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
import { copyText, toggleCheckAt } from '../../lib/markdown'
import { IconCopy } from '../../ui/icons'
import { applyFormat, continueList, type Edit } from '../../lib/mdEdit'
import { FormatBar } from './FormatBar'
import { ProjectSelect } from '../../ui/ProjectSelect'
import { ProjectChoices } from '../../ui/ProjectChoices'
import { addNotePhoto, insertAt, setPinned } from '../../domain/notes/organize'
import { fromTemplate, NOTE_TEMPLATES } from '../../domain/notes/templates'
import { compressImage } from '../../lib/image'
import { canRecord, recordVoice, type VoiceTake } from '../../lib/voice'
import { triageNote, type NoteTriage } from '../../domain/notes/triage'
import { tidyable } from '../../domain/notes/notebook'
import { rereadLink } from '../../domain/notes/reread'
import { needsRepair, noteSource } from '../../domain/notes/recap'
import { haptic } from '../../lib/haptic'
import { useJarvisToast } from '../jarvis/JarvisBar'
import { openJarvis } from '../jarvis/JarvisChat'

const notebookId = async (projectId: string) => (await import('../../domain/notes/notebook').then((m) => m.notebookOf(projectId)))?.id

/** V0.35 : tout ce qu'il faut pour proposer projet et fusion (sans IA). */
async function triageFor(id: string): Promise<NoteTriage | null> {
  const note = await db.notes.get(id)
  if (!note || note.deletedAt || note.notebook) return null
  const [notes, projects, tasks, lists, listItems] = await Promise.all([
    db.notes.filter((n) => !n.deletedAt).toArray(), db.projects.filter((p) => !p.deletedAt && p.status !== 'done').toArray(),
    db.tasks.filter((t) => !t.deletedAt && !!t.projectId).toArray(), db.lists.filter((l) => !l.deletedAt && !!l.projectId).toArray(), db.listItems.toArray(),
  ])
  return triageNote(note, notes, { projects, tasks, notes, lists, listItems })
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

  // V0.57 : une note de Reel restée brute (ou réduite à l'écran de connexion d'Instagram) est remise au propre à l'ouverture
  const repairing = useRef(false)
  useEffect(() => {
    if (!note || repairing.current || !needsRepair(note)) return
    repairing.current = true
    void (async () => {
      const [{ repairSharedNote }, { aiEndpoint }] = await Promise.all([import('../../domain/notes/recap'), import('../../domain/jarvis/run')])
      const r = await repairSharedNote(note.id, await aiEndpoint()).catch(() => null)
      if (!r) return
      const fresh = await db.notes.get(note.id)
      if (fresh) { setTitle(fresh.title); setBody(fresh.body) }
      toast.show(`Note remise au propre : ${r.title}`, { undo: async () => { await r.undo(); const n = await db.notes.get(note.id); if (n) { setTitle(n.title); setBody(n.body) } } })
    })()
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
  // V0.35 : suggestions de rangement une fois la note écrite (pas pendant la frappe)
  const [skipped, setSkipped] = useState<string[]>([])
  const triage = useLiveQuery(() => (editing ? Promise.resolve(null) : triageFor(id)), [id, editing, note?.projectId, note?.updatedAt], null)
  const fileIn = async (pid: string, name: string) => {
    await setNoteMeta(id, { projectId: pid })
    toast.show(`Rangée dans ${name}`, { undo: () => setNoteMeta(id, { projectId: null }) })
  }
  const mergeWith = async (other: string) => {
    await flush()
    const { execute } = await import('../../domain/jarvis/run')
    const r = await execute({ kind: 'mergeNotes', noteIds: [id, other] })
    toast.show(r.message, r.undo ? { undo: r.undo } : undefined)
    if (r.ok && r.screen) { pop(); push(r.screen) }
  }
  /** En quittant la note (Retour, glissement, onglet) : titre et projet proposés une fois l'écran fermé (voir plus bas). */
  const leave = async () => {
    await flush()
    pop()
  }
  // V0.45 : en quittant une note sans titre, Jarvis lui en donne un (Haiku, ou la première phrase hors ligne),
  // et propose le projet en même temps : un seul bandeau, avec Annuler pour le titre
  const open = useRef(true)
  useEffect(() => { open.current = true; return () => {
    open.current = false
    window.setTimeout(() => void (async () => {
      // Remontée aussitôt (mode strict de React en développement) : la note est encore ouverte
      if (open.current) return
      const { autoTitleNote } = await import('../../domain/notes/autoTitle')
      const named = await autoTitleNote(id).catch(() => null)
      // V0.48 : le projet de la note (ou celui reconnu à son texte) a un carnet : elle y entre, avec Annuler
      const { fileIntoNotebook } = await import('../../domain/notes/notebook')
      const filed = await fileIntoNotebook(id).catch(() => null)
      if (filed) {
        const where = `${filed.project.emoji ? `${filed.project.emoji} ` : ''}${filed.project.name}`
        toast.show(`${named ? `« ${named.title} » ajoutée` : 'Note ajoutée'} au carnet ${where} › ${filed.rubric.replace(/^\S+\s/, '')}`, { undo: filed.undo, action: { label: 'Ouvrir', run: () => void notebookId(filed.project.id).then((b) => b && push({ kind: 'note', id: b })) } })
        return
      }
      const t = await triageFor(id)
      // V0.60 : les projets possibles (2 au plus) en boutons, et « Autre… » qui rouvre la note pour tout choisir ou créer
      const picks = (t?.choices ?? []).slice(0, 2)
      const name = (p: { name: string; emoji?: string }) => `${p.emoji ? `${p.emoji} ` : ''}${p.name}`
      const choices = picks.length ? [
        ...picks.map((p) => ({ label: name(p), run: () => void setNoteMeta(id, { projectId: p.id }).then(() => toast.show(`Rangée dans ${p.name}`, { undo: () => setNoteMeta(id, { projectId: null }) })) })),
        { label: 'Autre…', run: () => push({ kind: 'note', id }) },
      ] : []
      const lead = named ? `Note titrée « ${named.title} ».` : ''
      if (choices.length) toast.show(`${lead ? `${lead} ` : ''}Ranger dans quel projet ?`, { choices: named ? [...choices, { label: 'Retirer le titre', run: () => void named.undo() }] : choices })
      else if (named) toast.show(`Note titrée « ${named.title} »`, { undo: named.undo })
    })(), 700)
  } }, [id])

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

  /** V0.48 : met au propre les rubriques du carnet qui ont reçu des passages (Haiku, un appel par rubrique). */
  const tidyNow = async () => {
    setFormatting(true)
    try {
      await flush()
      const [{ tidyNotebook }, { aiEndpoint, bumpAiCount }] = await Promise.all([import('../../domain/notes/notebook'), import('../../domain/jarvis/run')])
      const r = await tidyNotebook(id, await aiEndpoint())
      for (let i = 0; i < r.calls; i++) await bumpAiCount()
      const fresh = await db.notes.get(id)
      if (fresh) setBody(fresh.body)
      toast.show(r.message, r.undo && r.ok ? { undo: async () => { await r.undo!(); const n = await db.notes.get(id); if (n) setBody(n.body) } } : undefined)
    } catch { toast.show('Mise au propre impossible') } finally { setFormatting(false) }
  }

  /** V0.55 : relire le lien d'une note mal lue (écran de connexion Instagram, partage brut) : la note devient le récap. */
  const rereadNow = async () => {
    setFormatting(true)
    try {
      await flush()
      const [{ rereadNote }, { aiEndpoint }] = await Promise.all([import('../../domain/notes/reread'), import('../../domain/jarvis/run')])
      const r = await rereadNote(id, await aiEndpoint())
      const fresh = await db.notes.get(id)
      if (fresh) { setTitle(fresh.title); setBody(fresh.body) }
      toast.show(r.message, r.undo ? { undo: async () => { await r.undo!(); const n = await db.notes.get(id); if (n) { setTitle(n.title); setBody(n.body) } } } : undefined)
    } catch { toast.show('Relecture impossible') } finally { setFormatting(false) }
  }

  /** V0.36 : résumé en tête d'une note longue (dictée…), avec Annuler. */
  const summarize = async () => {
    setFormatting(true)
    try {
      await flush()
      const { execute } = await import('../../domain/jarvis/run')
      const r = await execute({ kind: 'noteSynth', noteId: id, mode: 'summary' })
      const fresh = await db.notes.get(id)
      if (fresh) setBody(fresh.body)
      toast.show(r.message, r.undo ? { undo: async () => { await r.undo!(); const n = await db.notes.get(id); if (n) setBody(n.body) } } : undefined)
    } finally { setFormatting(false) }
  }

  // V0.31 : photo et dictée directement dans la note (comme l'app Notes)
  const photoInput = useRef<HTMLInputElement>(null)
  const cursor = useRef<number | null>(null)
  const takeRef = useRef<VoiceTake | null>(null)
  const [voice, setVoice] = useState<'idle' | 'rec' | 'busy'>('idle')
  const stopVoice = async () => {
    const tk = takeRef.current
    if (!tk) return
    takeRef.current = null
    setVoice('busy')
    try {
      const blob = await tk.stop()
      if (!blob) { toast.show('Je n’ai rien entendu'); return }
      const [{ aiEndpoint }, { transcribeAudio }] = await Promise.all([import('../../domain/jarvis/run'), import('../../domain/jarvis/ai')])
      const ep = await aiEndpoint()
      if (!ep) { toast.show('Dictée indisponible hors ligne : utilise la dictée 🎙 du clavier'); return }
      const said = (await transcribeAudio(ep, blob)).trim()
      if (!said) { toast.show('Je n’ai rien compris, réessaie'); return }
      const pos = cursor.current ?? body.length
      const r = insertAt(body, pos, said)
      cursor.current = r.cursor
      pendingSel.current = [r.cursor, r.cursor]
      setEditing(true)
      setBody(r.value)
    } catch { toast.show('Transcription impossible : utilise la dictée 🎙 du clavier') } finally { setVoice('idle') }
  }
  const dictate = async () => {
    if (takeRef.current) { void stopVoice(); return }
    if (!canRecord()) { editAt(); toast.show('Touche 🎙 sur le clavier pour dicter'); return }
    cursor.current = ta.current && editing ? ta.current.selectionStart : body.length
    try {
      takeRef.current = await recordVoice(() => void stopVoice(), { silenceMs: 3000, maxMs: 180_000 })
      setVoice('rec')
      haptic(8)
    } catch { toast.show('Micro refusé : autorise-le dans Réglages › Safari › Micro') }
  }
  useEffect(() => () => takeRef.current?.cancel(), [])

  const flush = async () => {
    window.clearTimeout(timer.current)
    if ((title.trim() || body.trim()) && (!note || note.title !== title || note.body !== body)) await saveNote({ id, title, body, projectId })
  }

  // V0.52 : une note sans texte montre ses fichiers en premier, pas sous une page vide
  const filesFirst = !body.trim() && !editing
  const files = (
    <>
      {note?.attachmentIds.map((a) => (
        <div key={a} className="mt-2">
          {pdfIds.has(a)
            ? <PdfCard id={a} onInfo={async () => { await flush(); push({ kind: 'doc', id: a }) }} onOpen={() => setPdfOpen(a)} onRemove={async () => { const { detachFromNote } = await import('../../domain/docPdf'); const r = await detachFromNote(id, a); toast.show('PDF retiré de la note', { undo: r.undo }) }} />
            : <AttachmentView id={a} />}
        </div>
      ))}
      {note && note.attachmentIds.length > 0 && <TripFound noteId={id} files={note.attachmentIds.length} />}
    </>
  )

  /** V0.75 : le texte seul, sans la mise en forme, prêt à coller ailleurs. */
  const copyNow = async () => {
    try { await navigator.clipboard.writeText(copyText(body)); haptic(8); toast.show('Texte de la note copié') } catch { toast.show('Copie impossible : touche longuement le texte pour le sélectionner') }
  }

  return (
    <>
      <Header title="" kicker="Note" onBack={leave} right={note && <>{body.trim() && <button aria-label="Copier le texte de la note" className="tap flex items-center justify-center px-2 text-accent" onClick={() => void copyNow()}><IconCopy /></button>}<button aria-label={note.pinned ? 'Désépingler' : 'Épingler'} className={`tap px-2 text-[17px] ${note.pinned ? '' : 'opacity-40'}`} onClick={async () => { await setPinned(id, !note.pinned); toast.show(note.pinned ? 'Note désépinglée' : 'Note épinglée en tête') }}>📌</button>{body.trim() && <Button variant="ghost" className="max-[359px]:!px-1 max-[359px]:!text-[15px]" onClick={async () => { if (editing) { await flush(); setEditing(false) } else editAt() }}>{editing ? 'Aperçu' : 'Modifier'}</Button>}<Button variant="ghost" className="!text-[#ff3b30] max-[359px]:!px-1 max-[359px]:!text-[15px]" onClick={async () => {
        if (note.notebook) { const { deleteNotebook } = await import('../../domain/notes/notebook'); const r = await deleteNotebook(id); pop(); toast.show(`Carnet supprimé${r.restored ? ` · ${r.restored} note${r.restored > 1 ? 's' : ''} d’origine rendue${r.restored > 1 ? 's' : ''}` : ''}`, { undo: r.undo }); return }
        const undo = await deleteNote(id); pop(); toast.show('Note supprimée', { undo })
      }}>Supprimer</Button></>} />
      <div className="px-4">
        <input className="w-full bg-transparent text-[24px] font-semibold tracking-tight outline-none placeholder:text-ink-3" placeholder="Titre (facultatif)" value={title} onChange={(e) => setTitle(e.target.value)} />
        {/* V0.33 : modèles pour une note vierge (réunion, appel, idée, voyage, lecture, liste à cocher) */}
        {!title && !body && (
          <div className="mt-1 flex gap-1.5 overflow-x-auto pb-1" aria-label="Modèles de note">
            {NOTE_TEMPLATES.map((t) => (
              <button key={t.id} className="shrink-0 rounded-full bg-bg-2 px-3 py-1.5 text-[13.5px] active:opacity-70" onMouseDown={(e) => e.preventDefault()}
                onClick={() => { const f = fromTemplate(t.id); if (!f) return; setTitle(f.title); setBody(f.body); pendingSel.current = [f.body.length, f.body.length]; setEditing(true); requestAnimationFrame(() => ta.current?.focus()) }}>
                {t.emoji} {t.label}
              </button>
            ))}
          </div>
        )}
        {filesFirst && files}
        {editing ? (
          <textarea
            ref={ta}
            autoFocus={!initialId}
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
          <div className={`mt-2 text-[16.5px] leading-relaxed ${filesFirst && note?.attachmentIds.length ? 'min-h-16' : 'min-h-[30dvh]'}`} onClick={(e) => { if (e.target === e.currentTarget) editAt() }}>
            {(() => {
              // V0.57 : note tirée d'un Reel, d'une publication ou d'une page : la source en fiche, en tête
              // (un carnet en a plusieurs : chacune reste avec son passage)
              const src = body.trim() && !note?.notebook ? noteSource(body) : null
              if (!src) return null
              const label = src.kind === 'reel' ? 'Reel Instagram' : src.kind === 'post' ? 'Publication Instagram' : (() => { try { return new URL(src.url).hostname.replace(/^www\./, '') } catch { return 'Page web' } })()
              return (
                <a href={src.url} target="_blank" rel="noreferrer" className="mb-3 flex items-center gap-3 rounded-2xl bg-bg-2 px-3.5 py-2.5 active:opacity-70" onClick={(e) => e.stopPropagation()}>
                  <span className="text-[22px]" aria-hidden>{src.kind === 'web' ? '🔗' : src.kind === 'reel' ? '🎬' : '🖼️'}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12px] font-semibold uppercase tracking-wide text-ink-3">{label}</span>
                    <span className="block wrap-anywhere text-[15px] font-semibold text-ink-1">{src.author ?? 'Voir la source'}</span>
                  </span>
                  <span className="text-[14px] font-semibold text-accent">Ouvrir ↗</span>
                </a>
              )
            })()}
            {body.trim() ? <RichText text={(note?.notebook ? undefined : noteSource(body)?.rest) ?? body} onCheck={(l) => setBody((b) => toggleCheckAt(b, l))} onEdit={editAt} /> : <p className="text-ink-3" onClick={() => editAt()}>Touche pour écrire…</p>}
          </div>
        )}
        {editing && focused && <FormatBar target={ta} onApply={apply} onDone={() => { ta.current?.blur(); setEditing(false) }} />}
        <div className="mt-3 flex flex-wrap gap-2">
          <button className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[14px] font-semibold active:opacity-70 disabled:opacity-50 ${voice === 'rec' ? 'bg-[#ff3b30] text-white' : 'bg-bg-2 text-ink-1'}`} disabled={voice === 'busy'} onClick={dictate} aria-label="Dicter dans la note">
            {voice === 'rec' ? '■ Arrêter' : voice === 'busy' ? 'Je transcris…' : '🎙️ Dicter'}
          </button>
          <button className="inline-flex items-center gap-1.5 rounded-full bg-bg-2 px-3.5 py-2 text-[14px] font-semibold text-ink-1 active:opacity-70" onClick={() => photoInput.current?.click()} aria-label="Ajouter une photo">📷 Photo</button>
          <input ref={photoInput} type="file" accept="image/*" hidden onChange={async (e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (!f) return
            try {
              if (!note) await saveNote({ id, title, body: body || ' ', projectId })
              else await flush()
              const img = await compressImage(f)
              await addNotePhoto(id, img.blob, { width: img.width, height: img.height })
            } catch { toast.show('Photo impossible à ajouter') }
          }} />
        </div>
        {note && !editing && !note.notebook && rereadLink({ title, body }) && (
          <button className="mt-3 mr-2 inline-flex items-center gap-1.5 rounded-full bg-accent/12 px-3.5 py-2 text-[14px] font-semibold text-accent active:opacity-70 disabled:opacity-50" disabled={formatting} onClick={rereadNow}>
            {formatting ? 'Je relis…' : '🔄 Relire la publication'}
          </button>
        )}
        {note && !editing && body.trim() && !note.notebook && (
          <button className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-accent/12 px-3.5 py-2 text-[14px] font-semibold text-accent active:opacity-70 disabled:opacity-50" disabled={formatting} onClick={formatNow}>
            {formatting ? 'Mise en forme…' : '✨ Mettre en forme'}
          </button>
        )}
        {/* V0.48 : carnet de projet : mise au propre à la demande (IA, seulement les rubriques qui ont reçu du nouveau) */}
        {note?.notebook && !editing && tidyable(note).length > 0 && (
          <button className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-accent/12 px-3.5 py-2 text-[14px] font-semibold text-accent active:opacity-70 disabled:opacity-50" disabled={formatting} onClick={tidyNow}>
            {formatting ? 'Je regroupe…' : `✨ Mettre au propre (${tidyable(note).length} rubrique${tidyable(note).length > 1 ? 's' : ''} à regrouper)`}
          </button>
        )}
        {note?.notebook && <NotebookSources bookId={id} />}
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
        {triage && (triage.choices?.length && !skipped.includes('p') || triage.twins.some((t) => !skipped.includes(t.note.id)) || (triage.long && !skipped.includes('long'))) && (
          <div className="card mt-3 space-y-2 p-3" aria-label="Suggestions de rangement">
            <p className="text-[13px] font-semibold text-ink-2">✨ Jarvis propose</p>
            {/* V0.60 : plusieurs projets possibles (ou un nouveau), jamais une seule proposition imposée */}
            {!!triage.choices?.length && !skipped.includes('p') && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 text-[14px]">{triage.project ? <>Ranger dans <b>{triage.project.emoji ? `${triage.project.emoji} ` : ''}{triage.project.name}</b> ?</> : 'Ranger dans quel projet ?'}<span className="block wrap-anywhere text-[12px] text-ink-3">mots reconnus : {[...new Set(triage.choices.flatMap((c) => c.words))].slice(0, 4).join(', ')}</span></span>
                  <button className="tap shrink-0 text-[12.5px] text-ink-3" onClick={() => setSkipped((x) => [...x, 'p'])}>Non</button>
                </div>
                <ProjectChoices choices={triage.choices} projects={projects} suggestedName={title.split(/\s+/).slice(0, 3).join(' ')} onPick={(pid, name) => void fileIn(pid, name)} />
              </div>
            )}
            {triage.long && !skipped.includes('long') && (
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-[14px]">Note longue<span className="block wrap-anywhere text-[12px] text-ink-3">{triage.long} mots : un résumé en tête, l’essentiel en 10 secondes</span></span>
                <button className="tap shrink-0 text-[12.5px] text-ink-3" onClick={() => setSkipped((x) => [...x, 'long'])}>Non</button>
                <Button variant="tinted" className="shrink-0 !px-3 !py-1.5 text-[13.5px]" disabled={formatting} onClick={() => void summarize()}>Résumer</Button>
              </div>
            )}
            {triage.twins.filter((t) => !skipped.includes(t.note.id)).map((t) => (
              <div key={t.note.id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-[14px]">Même sujet que <button className="text-accent" onClick={async () => { await flush(); push({ kind: 'note', id: t.note.id }) }}>« {t.note.title || t.note.body.split('\n')[0]} »</button><span className="block wrap-anywhere text-[12px] text-ink-3">{t.why}</span></span>
                <button className="tap shrink-0 text-[12.5px] text-ink-3" onClick={() => setSkipped((x) => [...x, t.note.id])}>Non</button>
                <Button variant="tinted" className="shrink-0 !px-3 !py-1.5 text-[13.5px]" onClick={() => mergeWith(t.note.id)}>Réunir</Button>
              </div>
            ))}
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
        {!filesFirst && files}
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

/** V0.51 : le PDF de la note est un itinéraire pas encore rangé : un bouton en fait un voyage, jour par jour. */
function TripFound({ noteId, files }: { noteId: string; files: number }) {
  const show = useJarvisToast()
  const [found, setFound] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    void import('../../domain/jarvis/tripCalendar').then((m) => m.tripInNote(noteId)).then((s) => { if (live) setFound(s ? `${s.trip.title}${s.trip.version ? ` v${s.trip.version}` : ''}, ${s.trip.days.length} jours` : null) }).catch(() => {})
    return () => { live = false }
  }, [noteId, files])
  if (!found) return null
  return (
    <div className="card mt-3 p-3">
      <div className="text-[14.5px]">Ce PDF est un itinéraire ({found}). Je peux afficher son programme dans ta journée.</div>
      <Button variant="tinted" className="mt-2 w-full" disabled={busy} onClick={async () => {
        setBusy(true)
        try {
          const { adoptTripNote } = await import('../../domain/jarvis/tripCalendar')
          const r = await adoptTripNote(noteId)
          if (r.ok) setFound(null)
          if (r.clarify) openJarvis()
          else show(r)
        } finally { setBusy(false) }
      }}>Ranger cet itinéraire</Button>
    </div>
  )
}

/** V0.48 : les notes d'origine d'un carnet, à relire ou à ressortir. */
function NotebookSources({ bookId }: { bookId: string }) {
  const { push } = useNav()
  const toast = useToast()
  const sources = useLiveQuery(() => import('../../domain/notes/notebook').then((m) => m.notebookSources(bookId)), [bookId], [])
  if (!sources.length) return null
  return (
    <details className="card mt-3 p-3">
      <summary className="cursor-pointer text-[14px] font-semibold text-ink-2">Sources · {sources.length} note{sources.length > 1 ? 's' : ''} d’origine</summary>
      <p className="mt-1 text-[12.5px] text-ink-3">Leur texte est dans le carnet. « Ressortir » en refait une note à part (elle n’y revient plus d’elle-même).</p>
      <ul className="mt-1 divide-y divide-line">
        {sources.map((n) => (
          <li key={n.id} className="flex items-center gap-2 py-2">
            <span className="min-w-0 flex-1 wrap-anywhere text-[14px]">{n.title || n.body.split('\n')[0] || 'Sans titre'}<span className="block text-[12px] text-ink-3">{new Date(n.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}</span></span>
            <button className="tap shrink-0 text-[13px] text-accent" onClick={async () => { const { takeOut } = await import('../../domain/notes/notebook'); const undo = await takeOut(n.id); toast.show('Note ressortie du carnet', { undo, action: { label: 'Ouvrir', run: () => push({ kind: 'note', id: n.id }) } }) }}>Ressortir</button>
          </li>
        ))}
      </ul>
    </details>
  )
}
