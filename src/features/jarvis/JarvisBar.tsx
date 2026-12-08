import { useEffect, useRef, useState } from 'react'
import { useNav, type Screen } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { Sheet } from '../../ui/Sheet'
import { IconMic } from '../../ui/icons'
import { runJarvis, shortReply, takeAnnounced, type JarvisResult } from '../../domain/jarvis/run'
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

/** Affiche un résultat Jarvis : message, Annuler, et « Voir » quand il y a un écran utile. */
export function useJarvisToast() {
  const toast = useToast()
  const { push } = useNav()
  const show = (r: JarvisResult, prefix = ''): void => toast.show(`${prefix}${r.chat && r.message.length > 90 ? `${r.message.slice(0, 85).replace(/\s+\S*$/, '')}…` : r.message}`, {
    undo: r.undo,
    choices: r.choices?.map((c) => ({ label: c.label, run: async () => show(await c.apply()) })),
    action: r.choices ? undefined : r.chat ? { label: r.chat, run: () => openJarvis({}) } : r.apply ? { label: 'Appliquer', run: async () => show(await r.apply!()) }
      : !r.undo && r.screen ? { label: 'Voir', run: () => push(r.screen!) } : undefined,
  })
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
      if (rs.length === 1) show(rs[0])
      else if (rs.length > 1) {
        const ok = rs.filter((r) => r.ok).length
        toast.show(`Jarvis a rangé ${ok} capture${ok > 1 ? 's' : ''} venue${ok > 1 ? 's' : ''} de Rappels${rs.length > ok ? ` · ${rs.length - ok} à revoir dans l’Inbox` : ''}`, rs.length > ok ? { action: { label: 'Inbox', run: () => push({ kind: 'inbox' }) } } : undefined)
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
 * Envoie une phrase à Jarvis, avec les objets cités : commande sur ces objets, question, ou nouvelle tâche.
 * Renvoie false quand rien n'a été fait (la phrase doit rester dans le champ pour être reformulée).
 */
export function useJarvisSubmit() {
  const show = useJarvisToast()
  const { push } = useNav()
  return async (t: string, focus: Mention[], _opts: { pageTaskId?: string } = {}): Promise<boolean> => {
    // Une pastille seule, sans texte : on ouvre l'objet
    if (!t && focus.length === 1) {
      const m = focus[0]
      if (m.type === 'task' || m.type === 'note' || m.type === 'project' || m.type === 'list') push({ kind: m.type, id: m.id } as Screen)
      return true
    }
    if (!t) return false
    const objects = focus.filter((m) => m.type === 'task' || m.type === 'note')
    // Sur un objet cité, une demande d'action passe avant la question (« tu peux la supprimer ? »)
    const acts = objects.length > 0 && hasIntent(t, objects[0].type === 'note' ? 'note' : 'task') && !/^(?:qu|quand|combien|comment|pourquoi|est-ce|o[uù] |quel|c'est quoi)/i.test(t)
    if (!acts && shortReply(t) === null && await isQuestionFor(t)) { void askJarvis(t, { focus }); return true }
    const work = beginWork(t, focus)
    let r: JarvisResult
    try { r = await runJarvis(t, { fallback: isJarvisOpen() ? 'ask' : 'task', focus: focus.filter((m) => m.type !== 'resolution' && m.type !== 'list') as Target[] }) } finally { endWork(work) }
    // « @Roadtrip acheter un adaptateur » : la tâche créée va dans le projet mentionné, sans son nom dans le titre
    const project = focus.find((m) => m.type === 'project')
    if (project && r.ok && r.touched?.type === 'task' && r.touched.created) {
      const tk = await db.tasks.get(r.touched.id)
      if (tk && !tk.projectId) await updateTask(tk.id, { projectId: project.id, title: essentialTitle(tk.title.split(project.label).join(' ').replace(/\s+/g, ' ').trim()) || tk.title })
    }
    // Discussion ouverte : la réponse y est déjà (avec Annuler) ; le bandeau ne sert que pour choisir
    if (r.clarify && !isJarvisOpen()) openJarvis()
    else if (!isJarvisOpen() || r.choices || r.apply) show(r)
    return !r.keepText
  }
}

/** Barre du Cockpit : tape ou dicte. « @ » cite des tâches, notes ou projets (pastilles colorées, plusieurs possibles). */
export function JarvisBar({ autoFocus, onDone, taskId, page, seed, prefill, history }: { autoFocus?: boolean; onDone?: () => void; taskId?: string; page?: { type: 'task' | 'note' | 'project'; id: string }; seed?: Mention[]; prefill?: string; history?: boolean } = {}) {
  const toast = useToast()
  const submitTo = useJarvisSubmit()
  const [text, setText] = useState(prefill ?? '')
  const [busy, setBusy] = useState(false)
  const [listening, setListening] = useState<Listening | null>(null)
  const [help, setHelp] = useState(false)
  const input = useRef<HTMLInputElement>(null)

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
  const pick = (m: Mention) => {
    setText(dropMentionQuery(text))
    setPicked((p) => [...p.filter((x) => x.id !== m.id), m])
    setChoices([])
    input.current?.focus()
  }
  const unpick = (id: string) => setPicked((p) => p.filter((x) => x.id !== id))

  const submit = async (value = text) => {
    const raw = dropMentionQuery(value).trim()
    if ((!raw && !picked.length) || busy) return
    setBusy(true)
    // Le champ se vide tout de suite (Jarvis répond dans la discussion) ; il revient si rien n'a été fait
    const keep = { text: value, picked }
    setText('')
    try {
      const ok = await submitTo(raw, picked, { pageTaskId: taskId })
      if (ok) { setPicked([]); onDone?.() } else setText(keep.text)
    } catch (e) {
      setText(keep.text)
      throw e
    } finally { setBusy(false) }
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
        navigator.vibrate?.(8)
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
  // Focus tout de suite (le champ invisible garde le clavier ouvert en attendant), puis une seconde fois après l'animation
  useEffect(() => { if (autoFocus) { input.current?.focus(); setTimeout(() => input.current?.focus(), 250) } }, [autoFocus])

  return (
    <>
      <form className="relative flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <div className="field flex min-h-[46px] flex-wrap items-center gap-1.5 !py-1.5" onClick={() => input.current?.focus()}>
          {picked.map((m) => <MentionChip key={m.id} m={m} onRemove={() => unpick(m.id)} />)}
          <input
            ref={input}
            className="min-w-[9ch] flex-1 bg-transparent py-1 outline-none"
            placeholder={take ? 'Je t’écoute… (touche ■ quand tu as fini)' : hearing ? hearing : listening ? 'Je t’écoute…' : picked.length ? (picked.some((m) => m.type === 'project') && !picked.some((m) => m.type !== 'project') ? 'Nouvelle tâche dans ce projet, question…' : 'Que faire ? supprime, fait, reporte à lundi…') : 'Tâche, commande, question… (@ pour citer)'}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Backspace' && !text && picked.length) setPicked((p) => p.slice(0, -1)) }}
            enterKeyHint="send"
            aria-label="Jarvis"
            autoComplete="off"
            autoCorrect="on"
          />
          {history && <button type="button" onClick={(e) => { e.stopPropagation(); openJarvis() }} className="shrink-0 px-1 text-[15px] text-ink-3" aria-label="Historique de Jarvis">🕘</button>}
          <button type="button" onClick={(e) => { e.stopPropagation(); setHelp(true) }} className="shrink-0 px-1 text-[13px] font-semibold text-ink-3" aria-label="Exemples Jarvis">?</button>
        </div>
        <button type="button" onClick={() => void mic()} aria-label={take || listening ? 'Arrêter et envoyer' : 'Dicter à Jarvis'} className={`flex h-[46px] w-12 shrink-0 items-center justify-center rounded-xl ${take || listening ? 'bg-[#ff3b30] text-white' : 'bg-bg-3 text-accent'}`}>{busy || hearing ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : take || listening ? <span className="h-3.5 w-3.5 rounded-[3px] bg-white" /> : <IconMic />}</button>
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
          <p className="px-1 pt-1 text-[12.5px] text-ink-3">Hors de l’app : « Dis Siri, Jarvis » (voir Réglages › Jarvis) dépose la phrase dans Rappels ; elle est exécutée à la prochaine ouverture du Cockpit.</p>
        </div>
      </Sheet>
    </>
  )
}
