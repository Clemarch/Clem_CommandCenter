import { useEffect, useRef, useState } from 'react'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { Sheet } from '../../ui/Sheet'
import { IconMic } from '../../ui/icons'
import { runJarvis, takeAnnounced, type JarvisResult } from '../../domain/jarvis/run'
import { listen, speechSupported, type Listening } from '../../lib/speech'
import { isQuestionFor } from '../../domain/jarvis/answer'
import { askJarvis } from './JarvisChat'
import { insertMention, mentionKind, mentionQuery, resolveMentions, searchMentions, type Mention } from '../../domain/jarvis/mentions'
import { db } from '../../db/schema'
import { updateTask } from '../../domain/actions'
import { essentialTitle } from '../../domain/rules/title'
import { asksForSite, findSiteForTask } from '../../domain/jarvis/site'

/** Affiche un résultat Jarvis : message, Annuler, et « Voir » quand il y a un écran utile. */
export function useJarvisToast() {
  const toast = useToast()
  const { push } = useNav()
  const show = (r: JarvisResult, prefix = ''): void => toast.show(`${prefix}${r.message}`, {
    undo: r.undo,
    action: r.apply ? { label: 'Appliquer', run: async () => show(await r.apply!()) }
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

/** Barre du Cockpit : tape ou dicte. Une commande est exécutée ; sinon la phrase devient une tâche. */
export function JarvisBar({ autoFocus, onDone, taskId }: { autoFocus?: boolean; onDone?: () => void; taskId?: string } = {}) {
  const show = useJarvisToast()
  const toast = useToast()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [listening, setListening] = useState<Listening | null>(null)
  const [help, setHelp] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  const [picked, setPicked] = useState<Mention[]>([])
  const [choices, setChoices] = useState<Mention[]>([])
  const query = mentionQuery(text)
  useEffect(() => {
    if (query === null) { setChoices([]); return }
    let live = true
    void searchMentions(query).then((x) => { if (live) setChoices(x) })
    return () => { live = false }
  }, [query])
  const pick = (m: Mention) => {
    setText(insertMention(text, m))
    setPicked((p) => [...p.filter((x) => x.id !== m.id), m])
    input.current?.focus()
  }

  const submit = async (value = text) => {
    const raw = value.trim()
    if (!raw || busy) return
    setBusy(true)
    const { plain: t, focus } = resolveMentions(raw, picked)
    const done = () => { setText(''); setPicked([]); onDone?.() }
    try {
      // Une tâche visée : la page ouverte, ou la tâche mentionnée avec @
      const target = focus.find((m) => m.type === 'task')?.id ?? taskId
      // « trouve-moi le site pour faire ça » complète la tâche avec l'adresse
      if (target && asksForSite(t)) {
        done()
        toast.show('Je cherche le site sur le web…')
        show(await findSiteForTask(target))
        return
      }
      if (await isQuestionFor(t)) { done(); void askJarvis(t, { focus }); return }
      const r = await runJarvis(t, { fallback: 'task' })
      // « @Roadtrip acheter un adaptateur » : la tâche créée va dans le projet mentionné, sans son nom dans le titre
      const project = focus.find((m) => m.type === 'project')
      if (project && r.ok && r.touched?.type === 'task' && r.touched.created) {
        const tk = await db.tasks.get(r.touched.id)
        if (tk && !tk.projectId) await updateTask(tk.id, { projectId: project.id, title: essentialTitle(tk.title.split(project.label).join(' ').replace(/\s+/g, ' ').trim()) || tk.title })
      }
      done()
      show(r)
    } finally { setBusy(false) }
  }

  const mic = () => {
    if (listening) { listening.stop(); return }
    const l = speechSupported() ? listen((t) => setText(t), (final, error) => {
      setListening(null)
      if (error && error !== 'no-speech' && error !== 'aborted') {
        toast.show('Micro indisponible ici : utilise la dictée 🎙 du clavier')
        input.current?.focus()
      } else if (final) void submit(final)
    }) : null
    if (l) setListening(l)
    else { input.current?.focus(); toast.show('Touche 🎙 sur le clavier pour dicter') }
  }

  useEffect(() => () => listening?.abort(), [listening])
  useEffect(() => { if (autoFocus) setTimeout(() => input.current?.focus(), 250) }, [autoFocus])

  return (
    <>
      <form className="relative flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <input
          ref={input}
          className="field !pr-11"
          placeholder={listening ? 'Je t’écoute…' : taskId ? 'Sur cette tâche : « trouve-moi le site »…' : 'Tâche, commande, question… (@ pour citer)'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          enterKeyHint="send"
          aria-label="Jarvis"
        />
        <button type="button" onClick={() => setHelp(true)} className="absolute right-[64px] text-[13px] font-semibold text-ink-3" aria-label="Exemples Jarvis">?</button>
        <button type="button" onClick={mic} aria-label={listening ? 'Arrêter l’écoute' : 'Dicter à Jarvis'} className={`flex h-11 w-12 shrink-0 items-center justify-center rounded-xl ${listening ? 'bg-accent text-accent-ink animate-pulse' : 'bg-bg-3 text-accent'}`}><IconMic /></button>
      </form>
      {choices.length > 0 && (
        <div className="card mt-1.5 divide-y divide-line overflow-hidden" role="listbox" aria-label="Mentionner">
          {choices.map((m) => (
            <button key={m.type + m.id} type="button" role="option" className="flex w-full items-baseline gap-2 px-3 py-2 text-left active:bg-bg-3" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(m)}>
              <span className="w-12 shrink-0 text-[11.5px] font-semibold uppercase text-ink-3">{mentionKind(m.type)}</span>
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
