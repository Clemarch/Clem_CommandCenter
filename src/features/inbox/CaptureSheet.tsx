import { DOC_ACCEPT } from '../docs/accept'
import { useEffect, useRef, useState } from 'react'
import { Sheet } from '../../ui/Sheet'
import { Button } from '../../ui/primitives'
import { IconCamera, IconLink, IconMic } from '../../ui/icons'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { captureInbox } from '../../domain/actions'
import { compressImage } from '../../lib/image'
import { startRecording, type Recording } from '../../lib/audio'
import { extractUrl } from '../../lib/text'
import { isJarvisText } from '../../domain/jarvis/parse'
import { runJarvis, runPendingJarvisInbox, runPendingAndAnnounce } from '../../domain/jarvis/run'
import { useJarvisToast } from '../jarvis/JarvisBar'
import { openJarvis } from '../jarvis/JarvisChat'
import { DEST_LABEL, routeTo, type Dest } from '../../domain/jarvis/dest'

export function CaptureSheet() {
  const { captureOpen, setCaptureOpen, push } = useNav()
  const toast = useToast()
  const showJarvis = useJarvisToast()
  const DRAFT = 'cockpit.captureDraft'
  // Brouillon gardé à chaque frappe : rien n'est perdu si l'app est fermée en pleine saisie.
  const [text, setTextState] = useState(() => localStorage.getItem(DRAFT) ?? '')
  const setText = (v: string | ((cur: string) => string)) => setTextState((cur) => {
    const next = typeof v === 'function' ? v(cur) : v
    if (next) localStorage.setItem(DRAFT, next)
    else localStorage.removeItem(DRAFT)
    return next
  })
  const [busy, setBusy] = useState(false)
  // V0.44 : destination choisie à la capture (Auto = Jarvis décide, comme avant)
  const [dest, setDest] = useState<'auto' | Dest>('auto')
  const [rec, setRec] = useState<Recording | null>(null)
  const [recMs, setRecMs] = useState(0)
  const fileRef = useRef<HTMLInputElement>(null)
  const pdfRef = useRef<HTMLInputElement>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (captureOpen) setTimeout(() => taRef.current?.focus(), 50)
    else { rec?.cancel(); setRec(null) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captureOpen])

  useEffect(() => {
    if (!rec) return
    const start = Date.now()
    const iv = setInterval(() => setRecMs(Date.now() - start), 250)
    return () => clearInterval(iv)
  }, [rec])

  const close = () => setCaptureOpen(false)
  const done = (label = 'Capturé dans l’Inbox') => {
    close()
    toast.show(label, { action: { label: 'Trier', run: () => push({ kind: 'inbox' }) } })
  }

  const submitText = async () => {
    const t = text.trim()
    if (!t) return
    setBusy(true)
    try {
      if (dest !== 'auto') {
        const r = await routeTo(t, dest)
        if (r.ok || !r.keepText) { setText(''); setDest('auto'); close() }
        showJarvis(r)
        return
      }
      if (isJarvisText(t)) {
        // « Jarvis, … » tapé ou dicté dans la capture : exécuté tout de suite
        const r = await runJarvis(t)
        setText(''); close(); showJarvis(r)
        return
      }
      const id = await captureInbox({ kind: extractUrl(t) === t ? 'link' : 'text', text: t })
      setText('')
      // Capture claire (« dentiste jeudi 14h », « courses : lait ») : rangée tout de suite, avec Annuler
      const [r] = await runPendingJarvisInbox(id)
      if (r) { close(); showJarvis(r) } else done()
    } finally { setBusy(false) }
  }

  const onPhoto = async (f?: File) => {
    if (!f) return
    setBusy(true)
    try {
      const { blob, width, height } = await compressImage(f)
      await captureInbox({ kind: 'photo', blob, text: text.trim() || undefined, meta: { width, height } })
      setText('')
      done('Photo capturée')
    } catch (e) {
      toast.show(e instanceof Error ? e.message : 'Photo impossible')
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  // Un carnet de voyage devient projet, notes, tâches (lu sur l'iPhone) ; tout autre fichier va dans Documents
  const onPdf = async (f?: File) => {
    if (!f) return
    setBusy(true)
    try {
      // V0.52 : le même chemin que « Ajouter un PDF » de la page Documents
      const { addPdf } = await import('../../domain/jarvis/docCommands')
      const { trackLocal } = await import('../../domain/intake')
      const r = await trackLocal(f.name, () => addPdf(f, f.name))
      if (r.ok) setText('')
      close()
      if (r.clarify) openJarvis()
      else showJarvis(r)
    } catch (e) {
      toast.show(e instanceof Error ? `Document non rangé : ${e.message}` : 'Document illisible')
    } finally {
      setBusy(false)
      if (pdfRef.current) pdfRef.current.value = ''
    }
  }

  const toggleRec = async () => {
    if (rec) {
      const { blob, durationMs } = await rec.stop()
      setRec(null)
      await captureInbox({ kind: 'audio', blob, text: text.trim() || undefined, meta: { durationMs } })
      setText('')
      done('Mémo vocal capturé')
      // Transcrit puis rangé par Jarvis IA si elle est activée (sinon il attend dans l'Inbox)
      void runPendingAndAnnounce().catch(() => {})
      return
    }
    try {
      setRecMs(0)
      setRec(await startRecording())
    } catch (e) {
      toast.show(e instanceof Error ? e.message : 'Micro indisponible')
    }
  }

  const paste = async () => {
    try {
      const t = await navigator.clipboard.readText()
      if (t) setText((cur) => (cur ? `${cur}\n${t}` : t))
    } catch {
      toast.show('Presse-papier refusé : fais un appui long → Coller')
    }
  }

  const s = Math.floor(recMs / 1000)
  return (
    <Sheet open={captureOpen} onClose={close} title="Capture">
      <textarea
        ref={taRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder="Une idée, une tâche, un lien… (dictée : 🎙 du clavier)"
        className="field resize-none text-[17px] leading-snug"
        enterKeyHint="send"
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitText() } }}
      />
      <div role="radiogroup" aria-label="Où ça va" className="mt-2 flex items-center gap-1.5 text-[13.5px]">
        <span className="text-ink-3">Vers</span>
        {(['auto', 'task', 'event', 'note'] as const).map((k) => (
          <button key={k} role="radio" aria-checked={dest === k} onClick={() => setDest(k)}
            className={`tap rounded-full px-3 py-1 ${dest === k ? 'bg-accent font-semibold text-accent-ink' : 'bg-bg-2 text-ink-2'}`}>
            {k === 'auto' ? 'Auto' : DEST_LABEL[k]}
          </button>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-2">
        <Button aria-label="Photo" onClick={() => fileRef.current?.click()} disabled={busy || !!rec}><IconCamera /></Button>
        <Button aria-label={rec ? 'Arrêter' : 'Mémo vocal'} onClick={toggleRec} disabled={busy} className={rec ? '!bg-accent !text-accent-ink' : ''}>
          <IconMic />{rec && <span className="num text-[14px]">{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</span>}
        </Button>
        <Button aria-label="Coller" onClick={paste} disabled={busy || !!rec}><IconLink /></Button>
        <Button aria-label="Importer un document" onClick={() => pdfRef.current?.click()} disabled={busy || !!rec} className="text-[14px] font-semibold">Fichier</Button>
        <div className="flex-1" />
        <Button variant="primary" onClick={submitText} disabled={busy || !text.trim() || !!rec}>{dest === 'auto' ? 'Capturer' : 'Ranger'}</Button>
      </div>
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => onPhoto(e.target.files?.[0])} />
      <input ref={pdfRef} type="file" accept={DOC_ACCEPT} hidden onChange={(e) => onPdf(e.target.files?.[0])} />
      <p className="mt-3 text-[12.5px] text-ink-3">Tout est enregistré sur l’iPhone, même hors ligne. « Vers » choisit la destination : Auto laisse Jarvis ranger (ou l’Inbox s’il hésite), Tâche, Agenda (un événement daté) ou Note la range tout de suite. Une phrase claire (« dentiste jeudi 14h », « courses : lait ») est rangée tout de suite, avec Annuler. Fichier : un itinéraire devient un voyage ; tout autre document (billet, facture, Word, tableur…) va dans Documents.</p>
    </Sheet>
  )
}
