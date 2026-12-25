import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNav, type Screen } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { Sheet } from '../../ui/Sheet'
import { IconMic } from '../../ui/icons'
import { runJarvis, shortReply, takeAnnounced, type AttachedContent, type JarvisResult } from '../../domain/jarvis/run'
import { listen, speechSupported, type Listening } from '../../lib/speech'
import { canRecord, isStandalone, recordVoice, type VoiceTake } from '../../lib/voice'
import { aiEndpoint } from '../../domain/jarvis/run'
import { transcribeAudio } from '../../domain/jarvis/ai'
import { isQuestionFor } from '../../domain/jarvis/answer'
import { askJarvis, beginWork, consumeMic, endWork, isJarvisOpen, openJarvis } from './JarvisChat'
import { dropMentionQuery, mentionKind, mentionQuery, searchMentions, shortLabel, type Mention } from '../../domain/jarvis/mentions'
import { hasIntent, type Target } from '../../domain/jarvis/focused'
import { db } from '../../db/schema'
import { updateTask } from '../../domain/actions'
import { essentialTitle } from '../../domain/rules/title'
import { haptic } from '../../lib/haptic'
import { announceProposal } from './proposalStore'

/** Affiche un résultat Jarvis : message, Annuler, et « Voir » quand il y a un écran utile. */
export function useJarvisToast() {
  const toast = useToast()
  const { push } = useNav()
  const show = (r: JarvisResult, prefix = '', later = false): void => {
    // V0.63 : une proposition gardée dans l'Inbox a son propre bandeau, court, qui reste jusqu'à ta décision
    if (r.proposal && r.apply && !r.choices) { announceProposal(r.proposal); return }
    toast.show(`${prefix}${r.chat && r.message.length > 90 ? `${r.message.slice(0, 85).replace(/\s+\S*$/, '')}…` : r.message}`, {
    undo: r.undo,
    choices: r.choices?.map((c) => ({ label: c.label, run: async () => show(await c.apply()) })),
    action: r.choices ? undefined : r.chat ? { label: r.chat, run: () => openJarvis({}) } : r.apply ? { label: 'Appliquer', run: async () => show(await r.apply!()) }
      : !r.undo && r.screen ? { label: 'Voir', run: () => push(r.screen!) } : undefined,
    tone: r.choices || r.apply ? undefined : r.ok ? 'ok' : 'warn',
    ...(later ? { later } : {}),
    })
  }
  return show
}

/** Annonce les commandes Siri exécutées à l'ouverture. */
export function JarvisAnnouncer() {
  const show = useJarvisToast()
  const toast = useToast()
  const { push } = useNav()
  useEffect(() => {
    const drain = () => {
      const all = takeAnnounced()
      for (const q of all.filter((r) => r.question)) void askJarvis(q.question!)
      const rs = all.filter((r) => !r.question)
      // V0.42 : une annonce de fond attend qu'un Annuler en cours ait disparu
      if (rs.length === 1) show(rs[0], '', true)
      else if (rs.length > 1) {
        const ok = rs.filter((r) => r.ok).length
        toast.show(`Jarvis a rangé ${ok} capture${ok > 1 ? 's' : ''} venue${ok > 1 ? 's' : ''} de Rappels${rs.length > ok ? ` · ${rs.length - ok} à revoir dans l’Inbox` : ''}`, { later: true, ...(rs.length > ok ? { action: { label: 'Inbox', run: () => push({ kind: 'inbox' }) } } : {}) })
      }
    }
    drain()
    window.addEventListener('jarvis:results', drain)
    return () => window.removeEventListener('jarvis:results', drain)
  }, [show, toast, push])
  return null
}

export const JARVIS_EXAMPLES = [
  ['Sur une tâche citée (@ puis son nom)', 'supprime', 'pas nécessaire pour l’instant', 'c’est fait', 'décale à lundi et mets-la en urgent', 'ajoute aux détails : départ 9h du port', 'renomme en Réserver le bateau', 'mets-la dans le projet Roadtrip', 'focus 25 min'],
  ['Questions', 'j’ai quoi demain ?', 'organise ma journée', 'trouve-moi 1h demain pour le dossier', 'qu’est-ce qui est en retard ?', 'où j’en suis au sport ?', 'qu’est-ce que j’ai sur le Vietnam ?', 'bilan de la semaine'],
  ['Listes', 'ajoute du lait et des œufs aux courses', 'courses : pain, beurre', 'j’ai acheté le lait'],
  ['Tâches', 'appeler le plombier demain 18h', 'rappelle-moi de payer les impôts avant le 15, c’est important', 'réserver l’hôtel pour le projet roadtrip asie #voyage'],
  ['Cocher, reporter', 'plombier c’est fait', 'reporte les impôts à lundi', 'repousse le dentiste à plus tard'],
  ['Relances et réglages', 'mettre mes lentilles demain 8h30, rappel 5 min après', 'ajoute une relance de 10 min à lentilles', 'mets une sonnerie sur lentilles', 'mets impôts en critique'],
  ['Focus', 'focus 30 min sur les impôts', 'pomodoro', 'pendant le focus, autorise WhatsApp et Spotify', 'interdis YouTube', 'arrête le focus'],
  ['Corriger Jarvis', 'non, je voulais un fil continu tous les 2 jours', 'non, plutôt jeudi 18h', 'non, mets-le dans les courses', 'non, c’est une note', 'annule'],
  ['Réorganiser', 'supprime le plombier et les impôts', 'efface le lait des courses', 'mets réserver l’hôtel dans le projet Vietnam', 'transforme trier les photos en fil tous les 3 jours', 'passe appeler la banque en note', 'déplace le pain dans cadeaux inoushka'],
  ['Apprendre ton langage', 'retiens que quand je dis bouffe, c’est la liste Courses', 'retiens que quand je dis apprendre, c’est un fil tous les 2 jours'],
  ['Ranger', 'supprime les doublons', 'corrige les rappels', 'renomme lentilles en Mettre les lentilles'],
  ['Suivis et fils', '+1 sport', '+1 escalade en salle', 'séance photos : album 2019', 'nouveau fil : apprendre le thaï'],
  ['Notes et projets', 'note : le code du portail est 1234', 'mémo : rendez-vous chez le dentiste reporté', 'idée : une appli de recettes', 'retiens que la clé est chez la voisine', 'nouveau projet déménagement'],
  ['Courses en vrac', 'il manque du café', 'on n’a plus de beurre', 'acheter des piles'],
]

const CHIP: Record<Mention['type'], { color: string; icon: string }> = {
  task: { color: 'var(--c-accent)', icon: '☐' },
  note: { color: '#d48806', icon: '✎' },
  project: { color: '#8e44ad', icon: '◆' },
  resolution: { color: 'var(--c-ok)', icon: '◎' },
  list: { color: 'var(--c-ok)', icon: '≡' },
}

/** Pastille colorée et courte d'un objet cité (le texte tapé reste lisible à côté). */
export function MentionChip({ m, onRemove, onOpen }: { m: Mention; onRemove?: () => void; onOpen?: () => void }) {
  const c = CHIP[m.type]
  return (
    <span className="inline-flex max-w-full shrink-0 items-center gap-1 rounded-full py-0.5 pr-1 pl-2 text-[13.5px] font-semibold" style={{ color: c.color, background: `color-mix(in srgb, ${c.color} 14%, transparent)` }}>
      <button type="button" className="flex min-w-0 items-center gap-1" onClick={onOpen} title={m.label}>
        <span aria-hidden className="text-[11px]">{c.icon}</span>
        <span className="truncate">{shortLabel(m.label)}</span>
      </button>
      {onRemove && <button type="button" aria-label={`Retirer ${m.label}`} onClick={onRemove} className="-my-1 flex h-6 w-6 items-center justify-center rounded-full text-[15px] opacity-70">×</button>}
    </span>
  )
}

/**
 * Envoie une phrase à Jarvis, avec les objets cités (facultatifs depuis la V0.25) et un contenu joint :
 * commande, question, ou nouvelle tâche. Renvoie false quand rien n'a été fait (la phrase reste dans le champ).
 */
export function useJarvisSubmit() {
  const show = useJarvisToast()
  const { push } = useNav()
  return async (t: string, focus: Mention[], opts: { pageTaskId?: string; attached?: AttachedContent } = {}): Promise<boolean> => {
    // Une pastille seule, sans texte : on ouvre l'objet
    if (!t && focus.length === 1 && !opts.attached) {
      const m = focus[0]
      if (m.type === 'task' || m.type === 'note' || m.type === 'project' || m.type === 'list') push({ kind: m.type, id: m.id } as Screen)
      return true
    }
    if (!t && !opts.attached) return false
    const objects = focus.filter((m) => m.type === 'task' || m.type === 'note')
    // Sur un objet cité, une demande d'action passe avant la question (« tu peux la supprimer ? »)
    const acts = objects.length > 0 && hasIntent(t, objects[0].type === 'note' ? 'note' : 'task') && !/^(?:qu|quand|combien|comment|pourquoi|est-ce|o[uù] |quel|c'est quoi)/i.test(t)
    if (t && !acts && shortReply(t) === null && await isQuestionFor(t)) { void askJarvis(t, { focus, attached: opts.attached }); return true }
    const said = t || DOC_DEFAULT
    const work = beginWork(said, focus, opts.attached)
    let r: JarvisResult
    try { r = await runJarvis(said, { fallback: isJarvisOpen() ? 'ask' : 'task', focus: focus.filter((m) => m.type !== 'resolution' && m.type !== 'list') as Target[], ...(opts.attached ? { attached: opts.attached } : {}) }) } finally { endWork(work) }
    // « @Roadtrip acheter un adaptateur » : la tâche créée va dans le projet mentionné, sans son nom dans le titre
    const project = focus.find((m) => m.type === 'project')
    if (project && r.ok && r.touched?.type === 'task' && r.touched.created) {
      const tk = await db.tasks.get(r.touched.id)
      if (tk && !tk.projectId) await updateTask(tk.id, { projectId: project.id, title: essentialTitle(tk.title.split(project.label).join(' ').replace(/\s+/g, ' ').trim()) || tk.title })
    }
    // Discussion ouverte : la réponse y est déjà (avec Annuler et ses boutons de choix) ; pas de bandeau en double
    if (r.clarify && !isJarvisOpen()) openJarvis()
    else if (!isJarvisOpen() || ((r.choices || r.apply) && !r.clarify)) show(r)
    return !r.keepText
  }
}

/** Consigne par défaut d'un document envoyé sans texte. */
export const DOC_DEFAULT = 'Lis ce document : crée les événements et les tâches utiles, et dis-moi ce qui manque ou cloche'

/** Un PDF choisi dans la conversation, lu sur l'iPhone, en attente d'envoi. */
interface PickedDoc { kind: 'pdf' | 'image'; file: File; name: string; text: string; pages: number }

/** Sur iPhone et iPad, la touche Retour va à la ligne ; on envoie avec le bouton. */
const touchFirst = () => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true

/** Hauteur maximale du champ : 6 lignes environ, moins quand l'écran visible est court (clavier ouvert). */
const maxFieldHeight = () => Math.max(72, Math.min(168, Math.round((window.visualViewport?.height ?? window.innerHeight) * 0.3)))

/**
 * Le champ grandit avec le texte (retours à la ligne, long collage), jusqu'à environ 6 lignes, puis défile.
 * Mesure synchrone avant l'affichage : pas de saut visible.
 */
export function useAutoGrow(ref: React.RefObject<HTMLTextAreaElement | null>, value: string): void {
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    const max = maxFieldHeight()
    const h = Math.min(el.scrollHeight, max)
    el.style.height = `${h}px`
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden'
  }, [ref, value])
  useEffect(() => {
    const vv = window.visualViewport
    const again = () => { const el = ref.current; if (!el) return; el.style.height = 'auto'; const max = maxFieldHeight(); el.style.height = `${Math.min(el.scrollHeight, max)}px`; el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden' }
    vv?.addEventListener('resize', again)
    window.addEventListener('resize', again)
    return () => { vv?.removeEventListener('resize', again); window.removeEventListener('resize', again) }
  }, [ref])
}

/**
 * Champ de Jarvis (barre du Cockpit et conversation) : tape, colle, dicte, joins un PDF ; les liens sont lus.
 * « @ » cite encore un objet si on veut, mais ce n'est plus nécessaire : Jarvis retrouve seul ce dont tu parles.
 * `chat` : dans la conversation, Retour va à la ligne sur iPhone et un bouton envoie ; le trombone joint un PDF.
 */
export function JarvisBar({ autoFocus, onDone, taskId, page, seed, prefill, chat }: { autoFocus?: boolean; onDone?: () => void; taskId?: string; page?: { type: 'task' | 'note' | 'project'; id: string }; seed?: Mention[]; prefill?: string; chat?: boolean } = {}) {
  const toast = useToast()
  const submitTo = useJarvisSubmit()
  const show = useJarvisToast()
  const [text, setText] = useState(prefill ?? '')
  const [busy, setBusy] = useState(false)
  const [listening, setListening] = useState<Listening | null>(null)
  const [help, setHelp] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [doc, setDoc] = useState<PickedDoc | null>(null)
  const [reading, setReading] = useState(false)
  useAutoGrow(input, text)

  const [picked, setPicked] = useState<Mention[]>(seed ?? [])
  // Sur une page de tâche, de note ou de projet, l'objet ouvert est cité d'office (on peut retirer la pastille)
  const cite = page ?? (taskId ? { type: 'task' as const, id: taskId } : undefined)
  useEffect(() => {
    if (!cite) return
    const add = (m: Mention) => setPicked((p) => (p.some((x) => x.id === m.id) ? p : [m, ...p]))
    if (cite.type === 'task') void db.tasks.get(cite.id).then((t) => { if (t) add({ type: 'task', id: t.id, label: t.title, auto: true }) })
    else if (cite.type === 'note') void db.notes.get(cite.id).then((n) => { if (n) add({ type: 'note', id: n.id, label: n.title || n.body.split('\n')[0].slice(0, 60) || 'Note', auto: true }) })
    else void db.projects.get(cite.id).then((x) => { if (x) add({ type: 'project', id: x.id, label: x.name, auto: true }) })
  }, [cite?.type, cite?.id])
  const [choices, setChoices] = useState<Mention[]>([])
  const query = mentionQuery(text)
  useEffect(() => {
    if (query === null) { setChoices([]); return }
    let live = true
    void searchMentions(query, 7).then((x) => { if (live) setChoices(x.filter((m) => !picked.some((p) => p.id === m.id))) })
    return () => { live = false }
  }, [query, picked])
  /** Donne le focus sans toucher au curseur : iOS remet le curseur à l'ancienne place si on refocalise un champ déjà actif. */
  const focusField = () => { const el = input.current; if (el && document.activeElement !== el) el.focus({ preventScroll: true }) }
  const pick = (m: Mention) => {
    setText(dropMentionQuery(text))
    setPicked((p) => [...p.filter((x) => x.id !== m.id), m])
    setChoices([])
    focusField()
  }
  const unpick = (id: string) => setPicked((p) => p.filter((x) => x.id !== id))

  const submit = async (value = text) => {
    const raw = dropMentionQuery(value).trim()
    if ((!raw && !picked.length && !doc) || busy || reading) return
    setBusy(true)
    // Le champ se vide tout de suite (Jarvis répond dans la discussion) ; il revient si rien n'a été fait
    const keep = { text: value, doc }
    setText('')
    setDoc(null)
    try {
      let attached: AttachedContent | undefined
      if (keep.doc?.kind === 'image') attached = { kind: 'image', label: `Capture « ${keep.doc.name} »`, text: keep.doc.text }
      else if (keep.doc) {
        // V0.51 : un itinéraire devient un voyage (programme du jour, notes, tâches), pas une note vide avec un PDF
        const { parseTrip } = await import('../../domain/trip')
        if (parseTrip(keep.doc.text)) {
          const { receiveTrip } = await import('../../domain/jarvis/tripCalendar')
          const r = await receiveTrip(keep.doc.file, keep.doc.name, keep.doc.text, raw || `Voici mon itinéraire : ${keep.doc.name}`)
          if (!isJarvisOpen()) { if (r.clarify) openJarvis(); else show(r) }
          setPicked([])
          // Une question posée avec le PDF a sa réponse ensuite, à partir du voyage rangé
          if (raw && await isQuestionFor(raw)) await submitTo(raw, picked, { pageTaskId: taskId })
          onDone?.()
          return
        }
        // Le PDF est gardé dans une note (comme Capture › PDF), puis son texte part avec la demande
        const { importDocPdf } = await import('../../domain/docPdf')
        const r = await importDocPdf(keep.doc.file, keep.doc.name, keep.doc.text, { lock: false })
        attached = { kind: 'pdf', label: `PDF « ${keep.doc.name} »`, text: keep.doc.text, ...(r.noteId ? { noteId: r.noteId } : {}) }
      }
      const ok = await submitTo(raw, picked, { pageTaskId: taskId, ...(attached ? { attached } : {}) })
      if (ok) { setPicked([]); onDone?.() } else setText(keep.text)
    } catch (e) {
      setText(keep.text)
      if (keep.doc) setDoc(keep.doc)
      toast.show(e instanceof Error ? `Jarvis : ${e.message}` : 'Jarvis : erreur')
    } finally { setBusy(false) }
  }

  const onPdf = async (f?: File) => {
    if (fileRef.current) fileRef.current.value = ''
    if (!f) return
    setReading(true)
    if (/^image\//.test(f.type)) { await onImage(f); return }
    try {
      const { PDF_MAX } = await import('../../domain/docPdf')
      if (f.size > PDF_MAX) throw new Error('PDF trop lourd (30 Mo au plus)')
      const { pdfToText } = await import('../../lib/pdf')
      const raw = await pdfToText(f)
      const t = raw.replace(/\f/g, '\n').trim()
      if (!t) { toast.show('Ce PDF n’a pas de texte lisible (scan ?) : je ne peux pas le lire'); return }
      setDoc({ kind: 'pdf', file: f, name: f.name.replace(/\.pdf$/i, ''), text: t, pages: raw.split('\f').length })
      focusField()
    } catch (e) {
      toast.show(e instanceof Error ? `PDF illisible : ${e.message}` : 'PDF illisible')
    } finally { setReading(false) }
  }

  // V0.26 : capture d'écran ou photo : réduite sur l'iPhone, lue par l'IA (dates, heures, lieux, références), puis exploitée comme un PDF
  const onImage = async (f: File) => {
    try {
      const ep = await aiEndpoint()
      if (!ep) throw new Error('il faut l’IA (Réglages › Jarvis) et le réseau')
      const { compressImage } = await import('../../lib/image')
      const { blob } = await compressImage(f, 2000, 0.85)
      const { readImage } = await import('../../domain/jarvis/ai')
      const t = await readImage(ep, blob)
      if (!t) { toast.show('Je n’ai rien pu lire sur cette image'); return }
      const name = t.match(/^#\s+(.+)$/m)?.[1]?.trim().slice(0, 60) || f.name.replace(/\.\w+$/, '') || 'Capture'
      setDoc({ kind: 'image', file: f, name, text: t, pages: 1 })
      focusField()
    } catch (e) {
      toast.show(e instanceof Error ? `Image illisible : ${e.message}` : 'Image illisible')
    } finally { setReading(false) }
  }

  // Micro (V0.20) : enregistrement + transcription Whisper quand l'IA est réglée (marche dans l'app installée) ;
  // sinon reconnaissance du navigateur, surveillée : si elle ne renvoie rien, on le dit au lieu de rester muet.
  const [take, setTake] = useState<VoiceTake | null>(null)
  const [hearing, setHearing] = useState('')
  const takeRef = useRef<VoiceTake | null>(null)
  const finishTake = async () => {
    const tk = takeRef.current
    if (!tk) return
    takeRef.current = null
    setTake(null)
    const blob = await tk.stop()
    if (!blob) { toast.show('Je n’ai rien entendu. Touche le micro et parle, il s’arrête tout seul quand tu as fini'); return }
    const ep = await aiEndpoint()
    if (!ep) { toast.show('Transcription impossible (hors ligne ?) : utilise la dictée 🎙 du clavier'); input.current?.focus(); return }
    setHearing('Je transcris…')
    try {
      const said = await transcribeAudio(ep, blob)
      setHearing('')
      if (!said) { toast.show('Je n’ai rien compris, réessaie'); return }
      setText(said)
      void submit(said)
    } catch {
      setHearing('')
      toast.show('Transcription impossible : utilise la dictée 🎙 du clavier')
      input.current?.focus()
    }
  }
  const mic = async () => {
    if (takeRef.current) { void finishTake(); return }
    if (listening) { listening.stop(); return }
    const ep = canRecord() ? await aiEndpoint() : null
    if (ep) {
      try {
        const tk = await recordVoice(() => void finishTake())
        takeRef.current = tk
        setTake(tk)
        haptic(8)
      } catch {
        toast.show('Micro refusé : autorise-le dans Réglages › Safari › Micro, ou utilise la dictée 🎙 du clavier')
        input.current?.focus()
      }
      return
    }
    if (!speechSupported() || isStandalone()) { input.current?.focus(); toast.show('Touche 🎙 sur le clavier pour dicter'); return }
    let heard = false
    const l = listen((t) => { heard = true; setText(t) }, (final, error) => {
      setListening(null)
      if (error && error !== 'no-speech' && error !== 'aborted') {
        toast.show('Micro indisponible ici : utilise la dictée 🎙 du clavier')
        input.current?.focus()
      } else if (final) void submit(final)
      else toast.show('Je n’ai rien entendu')
    })
    if (!l) { input.current?.focus(); toast.show('Touche 🎙 sur le clavier pour dicter'); return }
    setListening(l)
    // Garde-fou : rien reçu en 7 s, on arrête et on le dit
    window.setTimeout(() => { if (!heard) l.abort() }, 7000)
  }
  useEffect(() => () => takeRef.current?.cancel(), [])
  // Ouvert par le bouton micro : on écoute tout de suite
  useEffect(() => { if (consumeMic()) void mic() }, [])

  useEffect(() => () => listening?.abort(), [listening])
  // Focus à l'ouverture (le champ invisible garde le clavier ouvert en attendant), puis une seconde fois après
  // l'animation, seulement si le champ ne l'a pas déjà : refocaliser un champ actif ramènerait le curseur en arrière.
  useEffect(() => {
    if (!autoFocus) return
    const el = input.current
    if (!el) return
    focusField()
    if (prefill) { const n = el.value.length; el.setSelectionRange(n, n) }
    const t = setTimeout(focusField, 250)
    return () => clearTimeout(t)
  }, [autoFocus])

  const multiline = Boolean(chat) && touchFirst()
  const hasContent = Boolean(text.trim() || doc)
  const placeholder = take ? 'Je t’écoute… (touche ■ quand tu as fini)' : hearing ? hearing : listening ? 'Je t’écoute…' : reading ? 'Je lis la pièce jointe…'
    : doc ? `Que faire de ${doc.kind === 'image' ? 'cette capture' : 'ce PDF'} ? (ou envoie tel quel)`
    : picked.length && picked.every((m) => m.type === 'note') ? 'Ta question, ou ce qu’il faut changer…'
    : picked.length ? (picked.some((m) => m.type === 'project') && !picked.some((m) => m.type !== 'project') ? 'Nouvelle tâche dans ce projet, question…' : 'Que faire ? supprime, fait, reporte à lundi…')
    : chat ? 'Écris à Jarvis…' : 'Tâche, commande, question…'

  return (
    <>
      {doc && (
        <div className="mb-1.5 flex items-center gap-2 rounded-xl border border-line bg-bg-2 px-3 py-2 text-[13.5px]">
          <span aria-hidden>{doc.kind === 'image' ? '🖼️' : '📄'}</span>
          <span className="min-w-0 flex-1 truncate font-semibold">{doc.name}</span>
          <span className="shrink-0 text-ink-3">{doc.kind === 'image' ? 'image lue' : `${doc.pages} p. · lu`}</span>
          <button type="button" aria-label="Retirer la pièce jointe" onClick={() => setDoc(null)} className="-my-2 -mr-2 flex h-9 w-9 items-center justify-center text-[17px] text-ink-3">×</button>
        </div>
      )}
      <form className="relative flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        {chat && (
          <>
            <input ref={fileRef} type="file" accept="application/pdf,.pdf,image/*" className="hidden" onChange={(e) => void onPdf(e.target.files?.[0])} />
            <button type="button" disabled={reading || busy} onClick={() => fileRef.current?.click()} aria-label="Joindre un PDF ou une capture d’écran" className="flex h-[46px] w-10 shrink-0 items-center justify-center rounded-xl bg-bg-3 text-[18px] text-ink-2 disabled:opacity-50">
              {reading ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : <span aria-hidden>📎</span>}
            </button>
          </>
        )}
        {/* Un toucher sur la marge du champ (pas dans le texte) y met le curseur ; un toucher dans le texte reste à iOS */}
        <div className="field flex min-h-[46px] min-w-0 flex-1 flex-wrap items-end gap-1.5 !py-1.5" onClick={(e) => { if (e.target === e.currentTarget) focusField() }}>
          {picked.map((m) => <MentionChip key={m.id} m={m} onRemove={() => unpick(m.id)} />)}
          <textarea
            ref={input}
            rows={1}
            className="block min-w-[9ch] flex-1 resize-none bg-transparent py-1 leading-[1.35] outline-none [overflow-wrap:anywhere]"
            style={{ overflowY: 'hidden', WebkitUserSelect: 'text', userSelect: 'text' }}
            placeholder={placeholder}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Backspace' && !text && picked.length) { setPicked((p) => p.slice(0, -1)); return }
              if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.shiftKey || e.altKey) return
              // Retour : envoie (barre du Cockpit, ordinateur) ; dans la conversation sur iPhone, va à la ligne
              if (multiline && !e.metaKey && !e.ctrlKey) return
              e.preventDefault()
              void submit()
            }}
            enterKeyHint={multiline ? 'enter' : 'send'}
            aria-label="Message pour Jarvis"
            autoComplete="off"
            autoCorrect="on"
            spellCheck
          />
          {!chat && <button type="button" onClick={(e) => { e.stopPropagation(); setHelp(true) }} className="shrink-0 self-center px-1 text-[13px] font-semibold text-ink-3" aria-label="Exemples Jarvis">?</button>}
        </div>
        {hasContent && !take && !listening ? (
          <button type="submit" disabled={busy || reading} aria-label="Envoyer à Jarvis" className="flex h-[46px] w-12 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-ink disabled:opacity-50" onMouseDown={(e) => e.preventDefault()}>
            {busy ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 19V5M5 12l7-7 7 7" /></svg>}
          </button>
        ) : (
          <button type="button" onClick={() => void mic()} aria-label={take || listening ? 'Arrêter et envoyer' : 'Dicter à Jarvis'} className={`flex h-[46px] w-12 shrink-0 items-center justify-center rounded-xl ${take || listening ? 'bg-[#ff3b30] text-white' : 'bg-bg-3 text-accent'}`}>{busy || hearing ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : take || listening ? <span className="h-3.5 w-3.5 rounded-[3px] bg-white" /> : <IconMic />}</button>
        )}
      </form>
      {choices.length > 0 && (
        <div className="card mt-1.5 divide-y divide-line overflow-hidden" role="listbox" aria-label="Citer">
          {choices.map((m) => (
            <button key={m.type + m.id} type="button" role="option" className="flex w-full items-center gap-2 px-3 py-2 text-left active:bg-bg-3" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(m)}>
              <span className="w-14 shrink-0 text-[11.5px] font-semibold uppercase" style={{ color: CHIP[m.type].color }}>{mentionKind(m.type)}</span>
              <span className="min-w-0 flex-1 truncate text-[14.5px]">{m.label}</span>
            </button>
          ))}
        </div>
      )}
      <Sheet open={help} onClose={() => setHelp(false)} title="Ce que Jarvis comprend">
        <p className="px-1 text-[13.5px] text-ink-3">Tape ou dicte une phrase. Une commande est exécutée tout de suite, avec Annuler. Une question ouvre la discussion : Jarvis répond, cite tes tâches et notes, et propose des actions que tu valides. Sans commande ni question, la phrase devient une tâche. Les questions courantes marchent hors ligne ; les autres passent par l’IA. Touche un exemple pour l’essayer.</p>
        <div className="mt-3 space-y-3 pb-2">
          {JARVIS_EXAMPLES.map(([title, ...ex]) => (
            <div key={title}>
              <div className="kicker mb-1">{title}</div>
              <div className="flex flex-wrap gap-1.5">
                {ex.map((e) => <button key={e} className="rounded-full border border-line bg-bg-2 px-3 py-1.5 text-left text-[13.5px]" onClick={() => { setText(e); setHelp(false); input.current?.focus() }}>« {e} »</button>)}
              </div>
            </div>
          ))}
          <p className="px-1 pt-1 text-[12.5px] text-ink-3">Hors de l’app : « Dis Siri, Jarvis » (voir Réglages › Raccourcis et guides) dépose la phrase dans Rappels ; elle est exécutée à la prochaine ouverture du Cockpit.</p>
        </div>
      </Sheet>
    </>
  )
}
