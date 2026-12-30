/**
 * Centre e-mails (V0.31) : toutes tes boîtes au même endroit, pour décider vite.
 * Tu vois chaque message (expéditeur, objet, extrait), tu le lis si besoin, puis tu choisis :
 * Jarvis (tâche, événement, note, liste), archive, corbeille, spam, ou plus tard.
 * Le ménage se fait par lot (sélection) ou par expéditeur, avec une règle pour la suite.
 * V0.34 : un appui sur une ligne la déplie avec toutes les actions (plus besoin d'ouvrir le message),
 * l'expéditeur a sa fiche (ses derniers e-mails), et les indésirables ont leur propre liste.
 */
import { useCallback, useDeferredValue, useEffect, useRef, useState } from 'react'
import { Header, Button, Empty, SectionTitle } from '../../ui/primitives'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { syncNow } from '../../bridge/mailbox'
import { runPendingJarvisInbox } from '../../domain/jarvis/run'
import {
  actMail, actSender, needsFolderMap, addRule, boxHealth, pauseBox, CAT_LABEL, probeMail, cachedMail, checkMail, groupByDay, listMail, mailStatus, matchMail, olderMail, senderName, STATE_LABEL,
  swipeActions, isRelayed, unsubscribeMail, flushMailQueue, isNetworkError, prefetchMail, queuedActs, queuedIds, withoutQueued, type MailAction, type MailList, type MailMsg, type MailSender, type MailStatus, type MailView as View, type RuleKind,
} from '../../domain/mail'
import { ABOVE_NAV, useBottomBar } from '../../lib/chrome'
import { whenIdle } from '../../app/screens'
import { MailSheet, RULE_LABEL } from './MailSheet'
import { MailSettings } from './MailSettings'
import { FolderMapSheet } from './FolderMapSheet'
import { MailHelp } from './MailHelp'
import { MailActions } from './MailActions'
import { SenderSheet } from './SenderSheet'
import { SwipeRow } from './SwipeRow'

/**
 * V0.31.2 : la méthode du Cockpit (GTD + Inbox Zero + courrier gris) :
 * À traiter = le sas (on décide une fois) ; À faire = ce qui a été projeté en tâche ou événement, jusqu'à l'archive ;
 * À lire = newsletters, promos, notifications ; Archivés = traité, rangé ou supprimé. Les indésirables à part.
 */
const VIEWS: Array<{ id: View; label: string; hint: string }> = [
  { id: 'todo', label: 'À traiter', hint: 'Le sas : décide une fois par message. Touche une ligne pour ses actions (Jarvis, Tâche, Archiver, Spam…), ou touche « Lire » pour l’ouvrir.' },
  { id: 'important', label: 'À faire', hint: 'Projetés par Jarvis ou gardés pour agir. Une fois l’action dans ton agenda ou tes tâches, archive-les.' },
  { id: 'aside', label: 'À lire', hint: 'Newsletters, promos, notifications : rien à faire. Lis quand tu veux, ou fais le ménage par expéditeur.' },
  { id: 'done', label: 'Archivés', hint: 'Archivés ou mis à la corbeille ces 90 derniers jours. Les indésirables sont à part.' },
]
const EXTRA: Array<{ id: View; label: string; hint: string }> = [
  { id: 'later', label: 'Reportés', hint: 'Ils reviennent seuls à leur date, là où ils étaient. « À traiter » pour les revoir tout de suite.' },
  { id: 'waiting', label: 'En attente', hint: 'Tu attends une réponse. Dès que l’expéditeur répond, l’attente se clôt et sa réponse arrive À traiter ; sinon le message revient à la date choisie, pour relancer.' },
  { id: 'spam', label: 'Indésirables', hint: 'Partis dans le dossier Indésirables de ta boîte : le filtre de ta boîte apprend, les suivants n’arrivent plus en réception.' },
]
const viewInfo = (v: View) => [...VIEWS, ...EXTRA].find((x) => x.id === v) ?? VIEWS[0]
const ACTION_DONE: Record<MailAction, string> = { trash: 'À la corbeille', archive: 'Archivé', move: 'Rangé', seen: 'Marqué lu', analyse: 'Envoyé à Jarvis', keep: 'Gardé dans À faire', restore: 'Remis à traiter', spam: 'Signalé indésirable', snooze: 'Reporté', wait: 'En attente · il revient s’il n’y a pas de réponse', toRead: 'Classé À lire · Jarvis s’en souviendra', toInbox: 'Classé À traiter · Jarvis s’en souviendra' }
const SWIPE_LABEL: Partial<Record<MailAction, string>> = { archive: 'Archiver', toRead: 'À lire', toInbox: 'À traiter' }
/** V0.47.2 : rangé dans le Cockpit seulement (La Poste relayée ou en pause) : on le dit, pour ne pas chercher dans Mail. */
const localNote = (local: string[] | undefined) => (local?.length ? ' · dans le Cockpit seulement (Mail le garde)' : '')
/** Ouvre la page de désabonnement, ou Mail avec la demande prête pour une adresse « mailto: ». */
function openUnsub(url: string) {
  if (/^mailto:/i.test(url)) window.location.href = url
  else window.open(url, '_blank', 'noopener')
}
const CAT_DOT: Record<MailMsg['cat'], string> = { action: 'bg-urg', personne: 'bg-accent', newsletter: 'bg-ink-3', notification: 'bg-ink-3' }

export function MailView() {
  const { pop, push } = useNav()
  const toast = useToast()
  const [view, setView] = useState<View>('todo')
  const [st, setSt] = useState<MailStatus | null>(null)
  const [data, setData] = useState<MailList | null>(null)
  const [loading, setLoading] = useState(false)
  const [offline, setOffline] = useState('')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState<MailMsg | null>(null)
  // V0.34 : la ligne dépliée (une à la fois) et la fiche expéditeur
  const [expanded, setExpanded] = useState<string | null>(null)
  const [who, setWho] = useState<string | null>(null)
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [settings, setSettings] = useState(false)
  const [help, setHelp] = useState(false)
  // V0.32 : une boîte à la fois si on veut (« » = toutes), recherche dans la liste, lots plus anciens
  const [acc, setAcc] = useState('')
  const [q, setQ] = useState('')
  // V0.37.1 : « Dossiers de la boîte » (proposé à la première ouverture d'une boîte, et quand un dossier manque)
  const [mapAcc, setMapAcc] = useState<string | null>(null)
  const retry = useRef<{ ids: string[]; action: MailAction } | null>(null)
  const [older, setOlder] = useState<'idle' | 'loading' | 'none' | 'error'>('idle')
  const olderTried = useRef(new Set<string>())

  // Écran fermé pendant une relève : la réponse n'a plus rien à afficher
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const load = useCallback(async (v: View, a = '') => {
    if (!mounted.current) return
    setLoading(true)
    try {
      // V0.41 : actions faites hors réseau d'abord, puis la liste ; les premiers à traiter sont lus d'avance
      if ((await queuedActs()).length) await flushMailQueue().catch(() => null)
      const list = await listMail(v, a)
      const shown = withoutQueued(list, await queuedIds())
      if (!mounted.current) return
      setData(shown); setOffline('')
      if (v === 'todo' || v === 'important') whenIdle(() => void prefetchMail(list).catch(() => 0))
    } catch (e) {
      // Copie locale illisible (base refermée) : la liste reste telle quelle, sans erreur
      const cached = await cachedMail(v, a).then(async (c) => (c ? withoutQueued(c, await queuedIds()) : null)).catch(() => null)
      if (!mounted.current) return
      if (cached) setData(cached)
      setOffline(isNetworkError(e) ? 'pas de réseau' : e instanceof Error ? e.message : 'Hors ligne')
    } finally { if (mounted.current) setLoading(false) }
  }, [])
  // V0.31.1 : état réel des boîtes à l'ouverture (connexion testée, pas seulement la dernière relève), puis chaque minute
  useEffect(() => {
    let alive = true
    const probe = () => probeMail().then((r) => { if (alive) setSt(r) }).catch(() => {})
    void mailStatus().then((r) => { if (alive) setSt(r) }).catch(() => setSt(null)).then(probe)
    // V0.35 : le serveur ne se reconnecte pas plus d'une fois toutes les 10 min par boîte ; ici on relit l'état
    const iv = window.setInterval(() => { if (document.visibilityState === 'visible') void probe() }, 5 * 60_000)
    return () => { alive = false; window.clearInterval(iv) }
  }, [])
  useEffect(() => { setPicked(new Set()); setExpanded(null); void load(view, acc) }, [view, acc, load])

  /** Tout est traité (à traiter, à faire, à lire) : on remonte le temps, 30 messages par boîte, sans IA. */
  const fetchOlder = useCallback(async (auto: boolean) => {
    olderTried.current.add(acc)
    setOlder('loading')
    try {
      const r = await olderMail(acc)
      setOlder(r.added ? 'idle' : r.boxes.some((b) => b.error) ? 'error' : 'none')
      if (r.added) { toast.show(`${r.added} e-mail${r.added > 1 ? 's' : ''} plus ancien${r.added > 1 ? 's' : ''} à traiter`); await load(view, acc) }
      else if (!auto) toast.show(r.boxes.find((b) => b.error)?.error ?? 'Plus rien d’ancien dans ta boîte de réception')
    } catch (e) { setOlder('error'); if (!auto) toast.show(e instanceof Error ? e.message : 'Relève impossible') }
  }, [acc, view, load, toast])
  useEffect(() => {
    const b = st?.boxes?.find((x) => x.mapped === false && x.state === 'ok' && !sessionStorage.getItem(`mail:folders:later:${x.key}`))
    if (b && !mapAcc) setMapAcc(b.key)
  }, [st, mapAcc])
  const closeMap = () => { if (mapAcc) sessionStorage.setItem(`mail:folders:later:${mapAcc}`, '1'); retry.current = null; setMapAcc(null) }
  const empty = data ? data.counts.todo + data.counts.important + data.counts.aside === 0 : false
  useEffect(() => {
    if (!empty || offline || !st?.configured || olderTried.current.has(acc)) return
    void fetchOlder(true)
  }, [empty, offline, st?.configured, acc, fetchOlder])

  /** V0.34.1 : un seul essai, à ta demande, après un refus d'identifiants. */
  const retryBox = async () => {
    setBusy(true)
    try { const r = await probeMail(true); setSt(r); toast.show(r.boxes?.some((x) => x.state === 'auth') ? 'Toujours refusé : le Cockpit attend avant de réessayer seul' : 'Connexion rétablie') } catch (e) { toast.show(e instanceof Error ? e.message : 'Essai impossible') } finally { setBusy(false) }
  }
  const togglePause = async (key: string, paused: boolean) => {
    setBusy(true)
    try { await pauseBox(key, paused); setSt(await mailStatus()); toast.show(paused ? 'En pause : plus aucune connexion à cette boîte' : 'Réactivée : prochaine relève automatique au plus tard dans une heure') } catch (e) { toast.show(e instanceof Error ? e.message : 'Impossible') } finally { setBusy(false) }
  }
  const check = async () => {
    setBusy(true)
    try {
      const r = await checkMail()
      toast.show(r.error ? `Relève : ${r.error}` : `${r.read ?? 0} nouveau${(r.read ?? 0) > 1 ? 'x' : ''} · ${r.kept ?? 0} pour Jarvis`)
      setSt(await mailStatus())
      await load(view, acc)
      if (r.kept) await afterJarvis()
    } catch (e) { toast.show(e instanceof Error ? e.message : 'Relève impossible') } finally { setBusy(false) }
  }
  /** Les messages partis vers Jarvis arrivent par la synchro, puis sont compris tout de suite. */
  const afterJarvis = async () => {
    await syncNow()
    const [r] = await runPendingJarvisInbox()
    if (r) toast.show(r.message, { undo: r.undo, action: r.screen ? { label: 'Ouvrir', run: () => push(r.screen!) } : undefined })
  }
  const act = async (ids0: string[], action: MailAction, target?: string) => {
    // V0.46.1 : La Poste relayée par l'iPhone : « Ranger dans… » se fait dans Mail (V0.47.2 : Archiver, Corbeille, Spam agissent dans le Cockpit)
    const relayed = action === 'move' ? new Set((data?.messages ?? []).filter(isRelayed).map((m) => m.id)) : new Set<string>()
    const ids = ids0.filter((id) => !relayed.has(id))
    if (ids.length < ids0.length) toast.show('La Poste (relayée par l’iPhone) : range ces messages dans Mail')
    if (!ids.length) return
    setExpanded(null)
    const accOf = new Map((data?.messages ?? []).map((m) => [m.id, m.acc]))
    // Optimiste : la ligne disparaît de la vue tout de suite
    setData((d) => (d ? { ...d, messages: d.messages.filter((m) => !ids.includes(m.id) || action === 'seen'), counts: d.counts } : d))
    setPicked(new Set()); setSelecting(false)
    try {
      const r = await actMail(ids, action, target)
      if (r.queued) { toast.show('Hors ligne : action gardée, elle part dès le retour du réseau'); await load(view, acc); return }
      const label = action === 'analyse' && target ? 'Jarvis crée la tâche' : ACTION_DONE[action]
      const missing = r.failed.find((f) => needsFolderMap(f.error))
      if (missing) {
        // Dossier introuvable : on ouvre la correspondance, puis l'action repart toute seule
        const box = accOf.get(missing.id)
        retry.current = { ids: r.failed.map((f) => f.id), action }
        if (box) setMapAcc(box)
        toast.show(`${ACTION_DONE[action] ?? 'Action'} : choisis d’abord le dossier de la boîte`)
      } else toast.show(r.failed.length ? `${r.done.length} fait${r.done.length > 1 ? 's' : ''}, ${r.failed.length} en échec : ${r.failed[0].error}` : `${label}${ids.length > 1 ? ` (${ids.length})` : ''}${localNote(r.local)}`)
      if (action === 'analyse' && r.done.length) await afterJarvis()
    } catch (e) { toast.show(e instanceof Error ? e.message : 'Action impossible') }
    await load(view, acc)
  }
  const rule = async (kind: RuleKind, pattern: string) => {
    try { await addRule(kind, pattern); toast.show(`${RULE_LABEL[kind]} : ${pattern}`) } catch (e) { toast.show(e instanceof Error ? e.message : 'Règle non enregistrée') }
  }
  const cleanSender = async (sender: string, action: 'trash' | 'archive' | 'spam', ruleKind?: RuleKind) => {
    setData((d) => (d ? { ...d, messages: d.messages.filter((m) => m.sender !== sender), senders: d.senders.filter((x) => x.sender !== sender) } : d))
    try {
      const r = await actSender(sender, action, ruleKind)
      // V0.37.1 : dossier introuvable : la correspondance s'ouvre, puis les messages restants repartent
      const missing = r.failed.filter((f) => needsFolderMap(f.error))
      if (missing.length) {
        retry.current = { ids: missing.map((f) => f.id), action }
        const box = st?.boxes?.find((b) => !b.mapped)?.key ?? st?.boxes?.[0]?.key
        if (box) setMapAcc(box)
      }
      const n = r.done.length, s = n > 1 ? 's' : ''
      const what = action === 'trash' ? 'à la corbeille' : action === 'spam' ? `signalé${s} indésirable${s}` : `archivé${s}`
      toast.show(`${n} message${s} ${what}${ruleKind ? ` · ${RULE_LABEL[ruleKind].toLowerCase()} à l’avenir` : ''}${r.failed.length ? ` · ${r.failed.length} en échec : ${r.failed[0].error}` : localNote(r.local)}`)
    } catch (e) { toast.show(e instanceof Error ? e.message : 'Ménage impossible') }
    await load(view, acc)
  }
  /**
   * Se désabonner : jamais l'IA. Si l'expéditeur l'accepte (RFC 8058), la boîte aux lettres le fait sans ouvrir de page.
   * Sinon sa page (ou Mail, pour une adresse) s'ouvre tout de suite, dans le geste : Safari bloque une fenêtre ouverte après une attente.
   */
  const unsubscribe = (s: Pick<MailSender, 'sender' | 'unsub' | 'id' | 'oneClick'>) => {
    if (!s.unsub) return
    const after = { action: { label: 'Archiver ses messages', run: () => void cleanSender(s.sender, 'archive', 'aside') } }
    if (!s.oneClick || !s.id) {
      openUnsub(s.unsub)
      toast.show(s.unsub.startsWith('mailto:') ? 'Mail s’ouvre avec la demande de désabonnement : envoie-la.' : 'Page de désabonnement ouverte : confirme-la.', after)
      return
    }
    const id = s.id
    void (async () => {
      try {
        const r = await unsubscribeMail(id)
        if (r.ok) toast.show(`Désabonné de ${s.sender}`, after)
        else toast.show(r.error ?? 'L’expéditeur demande de passer par sa page', r.url ? { action: { label: 'Ouvrir sa page', run: () => openUnsub(r.url!) } } : undefined)
      } catch (e) { toast.show(e instanceof Error ? e.message : 'Désabonnement impossible') }
    })()
  }
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const boxes = st?.boxes ?? []
  const all = data?.messages ?? []
  const dq = useDeferredValue(q)
  const messages = dq ? all.filter((m) => matchMail(m, dq)) : all
  const swipe = swipeActions(view)
  const laterCount = data?.counts.later ?? 0
  const spamCount = data?.counts.spam ?? 0
  const waitCount = data?.counts.waiting ?? 0
  const counts = data?.counts
  const ids = [...picked]
  // Barre de sélection : Jarvis et Retour se rangent le temps de choisir (plus de chevauchement)
  useBottomBar(selecting)

  const row = (m: MailMsg) => (
    <SwipeRow key={m.id} disabled={selecting} left={swipe.left && SWIPE_LABEL[swipe.left]} right={swipe.right && SWIPE_LABEL[swipe.right]}
      onLeft={() => swipe.left && void act([m.id], swipe.left)} onRight={() => swipe.right && void act([m.id], swipe.right)}>
    <div className="flex items-stretch border-b border-line bg-bg-1 last:border-0">
      {selecting && (
        <button aria-label={picked.has(m.id) ? 'Désélectionner' : 'Sélectionner'} onClick={() => toggle(m.id)} className="tap flex w-10 shrink-0 items-center justify-center">
          <span className={`flex h-[22px] w-[22px] items-center justify-center rounded-full border-2 ${picked.has(m.id) ? 'border-accent bg-accent text-white' : 'border-ink-3'}`}>{picked.has(m.id) && '✓'}</span>
        </button>
      )}
      <div className="min-w-0 flex-1">
      <button aria-expanded={selecting ? undefined : expanded === m.id} className={`block w-full py-2.5 text-left ${selecting ? 'pr-3' : 'px-3'}`} onClick={() => (selecting ? toggle(m.id) : setExpanded(expanded === m.id ? null : m.id))}>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${m.seen ? 'opacity-0' : CAT_DOT[m.cat]}`} />
          <span className={`min-w-0 flex-1 wrap-anywhere text-[15px] ${m.seen ? '' : 'font-semibold'}`}>{senderName(m.from)}</span>
          <span className="shrink-0 text-[12px] text-ink-3">{new Date(m.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</span>
        </span>
        <span className="block wrap-anywhere pl-3.5 text-[14px]">{m.subject || '(sans objet)'}</span>
        <span className="line-clamp-2 pl-3.5 text-[12.5px] text-ink-3">
          {acc ? '' : `${m.box} · `}{m.state === 'new' ? CAT_LABEL[m.cat] : (m.state === 'snoozed' || m.state === 'waiting') && m.until ? `${m.state === 'waiting' ? 'Attend une réponse · relance ' : 'Revient '} ${new Date(m.until).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : STATE_LABEL[m.state]}{m.snippet && expanded !== m.id ? ` · ${m.snippet}` : ''}
        </span>
      </button>
      {expanded === m.id && !selecting && (
        <div className="space-y-1.5 px-3 pb-3">
          {/* V0.39.1 : l'aperçu déplié est le bouton « Lire » : un toucher ouvre le message entier mis en forme */}
          <button aria-label="Lire" className="ml-3.5 block w-[calc(100%-0.875rem)] rounded-xl bg-bg-2 px-3 py-2 text-left active:opacity-70" onClick={() => setOpen(m)}>
            {m.snippet && <span className="block line-clamp-5 text-[14px] leading-snug text-ink-2">{m.snippet}{m.snippet.length >= 299 ? '…' : ''}</span>}
            <span className="mt-0.5 block text-[13px] font-semibold text-accent">Lire le message ›</span>
          </button>
          {m.why && <p className="pl-3.5 text-[12px] text-ink-3">Pourquoi ici : {m.why}</p>}
          <MailActions msg={m} onAct={(a, t) => void act([m.id], a, t)} onSender={() => setWho(m.sender)}
            onUnsubscribe={m.unsub ? () => unsubscribe({ sender: m.sender, unsub: m.unsub, id: m.id, oneClick: m.oneClick }) : undefined} />
        </div>
      )}
      </div>
    </div>
    </SwipeRow>
  )

  return (
    <>
      <Header title="E-mails" kicker={counts ? `${counts.todo} à traiter · ${counts.important} à faire` : st?.configured === false ? 'Aucune boîte connectée' : 'Tes boîtes'} onBack={pop}
        right={<>
          {st?.configured && <Button variant="ghost" className="text-[14px]" disabled={busy} onClick={check}>{busy ? 'Relève…' : 'Relever'}</Button>}
          <Button variant="ghost" className="text-[14px]" onClick={() => setHelp(true)} aria-label="Quel bouton choisir ?">?</Button>
          <Button variant="ghost" className="text-[14px]" onClick={() => setSettings(true)} aria-label="Réglages des e-mails">⚙︎</Button>
        </>} />
      <div className="px-4 pb-28">
        {st && !st.configured && (
          <div className="card space-y-2 p-4 text-[14px] text-ink-2">
            <p>Aucune boîte connectée. Ajoute La Poste et iCloud (deux secrets chacune dans Cloudflare), et une boîte Google avec « Connecter un compte Google » : tout est dans le guide e-mails.</p>
            <Button className="w-full" onClick={() => setSettings(true)}>Connecter une boîte</Button>
          </div>
        )}
        {boxes.length > 0 && (
          <>
            <div className="flex gap-1.5 overflow-x-auto pb-0.5" role="tablist" aria-label="Filtrer par boîte">
              {boxes.length > 1 && (
                <button role="tab" aria-selected={!acc} onClick={() => setAcc('')} className={`shrink-0 rounded-full px-2.5 py-1 text-[12.5px] ${!acc ? 'bg-accent text-accent-ink font-semibold' : 'bg-bg-3 text-ink-2'}`}>Toutes</button>
              )}
              {boxes.map((b) => {
                const h = boxHealth(b)
                const on = acc === b.key
                const n = data?.open?.[b.key]
                return (
                  <button key={b.key} role="tab" aria-selected={on} aria-label={`${b.box} : ${h.label}${n ? `, ${n} ouverts` : ''}`} onClick={() => setAcc(on ? '' : b.key)}
                    className={`shrink-0 rounded-full px-2.5 py-1 text-[12.5px] ${on ? 'bg-accent text-accent-ink font-semibold' : h.tone === 'bad' ? 'bg-imp/10 text-imp' : h.tone === 'warn' ? 'bg-[#ff9500]/12 text-[#c76f00]' : 'bg-bg-3 text-ink-2'}`}>
                    {h.dot} {b.box}{h.tone !== 'ok' ? ` · ${h.label}` : n ? ` · ${n}` : ''}
                  </button>
                )
              })}
            </div>
            {(() => {
              // État de la boîte filtrée (ou de celle qui a un souci) en une ligne, sans toucher la pastille
              const b = boxes.find((x) => x.key === acc) ?? boxes.find((x) => boxHealth(x).tone !== 'ok')
              if (!b) return null
              const h = boxHealth(b)
              if (h.tone === 'ok' && !acc) return null
              return (
                <div className="mt-1 px-1 text-[12px] text-ink-3">
                  <p>{b.box} : {h.detail}</p>
                  {!b.google && (
                    <div className="mt-1 flex gap-4 text-[13px] text-accent">
                      {b.held && <button disabled={busy} onClick={() => void retryBox()}>Réessayer la connexion</button>}
                      <button disabled={busy} onClick={() => void togglePause(b.key, !b.paused)}>{b.paused ? 'Réactiver' : 'Mettre en pause'}</button>
                    </div>
                  )}
                </div>
              )
            })()}
          </>
        )}
        {offline && <p className="mt-2 text-[12.5px] text-ink-3">Hors ligne : dernière liste connue ({offline}).</p>}

        {data && (
          <div className="card mt-3 grid grid-cols-4 divide-x divide-line py-2 text-center">
            {[['Reçus', data.week.received], ['Importants', data.week.important], ['Analysés', data.week.analysed], ['Rangés', data.week.archived + data.week.trashed]].map(([k, v]) => (
              <div key={k as string}><div className="num text-[20px] font-semibold">{v}</div><div className="text-[11.5px] text-ink-3">{k} · 7 j</div></div>
            ))}
          </div>
        )}

        <div className="mt-3 flex gap-1 overflow-x-auto rounded-xl bg-bg-3 p-1 text-[13.5px]" role="tablist">
          {VIEWS.map((v) => (
            <button key={v.id} role="tab" aria-selected={view === v.id} className={`flex-1 shrink-0 whitespace-nowrap rounded-lg px-2 py-1.5 ${view === v.id ? 'bg-bg-1 font-semibold shadow-sm' : 'text-ink-2'}`} onClick={() => setView(v.id)}>
              {v.label}{counts && v.id !== 'done' ? ` ${counts[v.id]}` : ''}
            </button>
          ))}
        </div>

        <p className="mt-2 px-1 text-[12.5px] text-ink-3">{viewInfo(view).hint}{swipe.left ? ` Balaye une ligne : ← ${SWIPE_LABEL[swipe.left]}${swipe.right ? `, → ${SWIPE_LABEL[swipe.right]}` : ''}.` : ''}</p>
        {(view === 'later' || view === 'spam' || view === 'waiting') ? <button className="mt-1 px-1 text-[13px] text-accent" onClick={() => setView('todo')}>‹ Retour à À traiter</button> : (laterCount > 0 || spamCount > 0 || waitCount > 0) && (
          <div className="mt-1 flex gap-4 px-1 text-[13px] text-accent">
            {waitCount > 0 && <button onClick={() => setView('waiting')}>⏳ {waitCount} en attente ›</button>}
            {laterCount > 0 && <button onClick={() => setView('later')}>⏰ {laterCount} reporté{laterCount > 1 ? 's' : ''} ›</button>}
            {spamCount > 0 && <button onClick={() => setView('spam')}>🚫 {spamCount} indésirable{spamCount > 1 ? 's' : ''} ›</button>}
          </div>
        )}
        {all.length > 6 && (
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Chercher (expéditeur, objet…)" aria-label="Chercher dans les e-mails" className="field mt-2 !py-2 text-[15px]" />
        )}
        {empty && view !== 'done' && (
          <div className="card mt-3 p-4 text-center text-[14px]">
            {older === 'loading' ? <p className="text-ink-2">Tout est traité 🎉 Je récupère des e-mails plus anciens de ta boîte de réception…</p>
              : older === 'none' ? <p className="text-ink-2"><span className="font-semibold">Inbox Zero.</span> Plus rien d’ancien dans ta boîte de réception{acc ? ' (cette boîte)' : ''}.</p>
              : <><p className="text-ink-2">Tout est traité 🎉</p><Button className="mt-2" onClick={() => void fetchOlder(false)}>Récupérer des e-mails plus anciens</Button></>}
          </div>
        )}
        {view === 'important' && messages.some((m) => m.state === 'sent') && (
          <Button className="mt-2 w-full" onClick={() => act(messages.filter((m) => m.state === 'sent').map((m) => m.id), 'archive')}>
            Archiver les {messages.filter((m) => m.state === 'sent').length} déjà projetés
          </Button>
        )}
        <SectionTitle count={messages.length} right={messages.length > 0 && <button className="tap -my-3 text-[14px] text-accent" onClick={() => { setSelecting((v) => !v); setPicked(new Set()) }}>{selecting ? 'Terminé' : 'Sélectionner'}</button>}>
          {viewInfo(view).label}
        </SectionTitle>
        {selecting && messages.length > 0 && (
          <button className="mb-2 px-1 text-[13px] text-accent" onClick={() => setPicked(picked.size === messages.length ? new Set() : new Set(messages.map((m) => m.id)))}>{picked.size === messages.length ? 'Tout désélectionner' : 'Tout sélectionner'}</button>
        )}
        {loading && !data && <Empty>Chargement…</Empty>}
        {data && messages.length === 0 && !empty && (
          <Empty>{q ? `Rien pour « ${q} ».` : view === 'todo' ? 'Rien à traiter. Les nouveaux messages arrivent ici à chaque relève (tous les quarts d’heure, toutes les 2 h pour La Poste).' : view === 'done' ? 'Rien de traité ces 90 derniers jours.' : 'Aucun message ici.'}</Empty>
        )}
        {groupByDay(messages).map((g) => (
          <div key={g.day} className="cv-auto">
            <div className="mt-3 mb-1 px-1 text-[12.5px] font-semibold text-ink-3 uppercase">{g.day}</div>
            <div className="card overflow-hidden">{g.messages.map(row)}</div>
          </div>
        ))}
        {view === 'todo' && !empty && !q && st?.configured && older !== 'none' && (
          <button className="mt-3 w-full py-2 text-center text-[13.5px] text-accent disabled:opacity-50" disabled={older === 'loading'} onClick={() => void fetchOlder(false)}>
            {older === 'loading' ? 'Je récupère…' : 'Récupérer 30 e-mails plus anciens'}
          </button>
        )}
        {(view === 'todo' || view === 'aside') && (data?.senders.length ?? 0) > 0 && (
          <>
            <SectionTitle count={data!.senders.length}>Ménage rapide</SectionTitle>
            <div className="card px-3">
              {data!.senders.slice(0, 6).map((s) => (
                <div key={s.sender} className="border-b border-line py-2.5 last:border-0">
                  <button className="block w-full min-w-0 text-left" onClick={() => setWho(s.sender)} aria-label={`Voir les e-mails de ${senderName(s.name)}`}>
                    <span className="block wrap-anywhere text-[14.5px]">{senderName(s.name)} <span className="text-accent">›</span></span>
                    <span className="block wrap-anywhere text-[12px] text-ink-3">{s.n} messages · {s.sender}</span>
                  </button>
                  <div className={`mt-1.5 grid gap-1.5 text-[12.5px] font-semibold ${s.unsub ? 'grid-cols-4' : 'grid-cols-3'}`}>
                    <button className="min-h-[34px] rounded-lg bg-bg-3" onClick={() => void cleanSender(s.sender, 'archive', 'aside')}>Archiver</button>
                    <button className="min-h-[34px] rounded-lg bg-imp/10 text-imp" onClick={() => void cleanSender(s.sender, 'trash', 'aside')}>Corbeille</button>
                    <button className="min-h-[34px] rounded-lg bg-imp/10 text-imp" onClick={() => void cleanSender(s.sender, 'spam', 'ignore')}>Spam</button>
                    {s.unsub && <button className="min-h-[34px] rounded-lg bg-urg/12 text-urg" onClick={() => unsubscribe(s)}>Désabonner</button>}
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-1 px-1 text-[12px] text-ink-3">Touche un nom pour voir ses derniers e-mails. Chaque bouton agit sur tous ses messages encore dans la boîte (sans IA) : Archiver et Corbeille rangent les suivants dans À lire, Spam les masque. Une newsletter que tu ne lis plus : Désabonner.</p>
          </>
        )}

      </div>

      {selecting && picked.size > 0 && (
        <div className="glass vv-fix fixed inset-x-3 z-30 grid grid-cols-5 gap-1 rounded-2xl p-2 text-[12.5px] shadow-lg" style={{ bottom: ABOVE_NAV, background: 'var(--c-bg-2)' }}>
          <Button className="!px-1" onClick={() => act(ids, 'analyse')}>Analyser</Button>
          <Button className="!px-1" onClick={() => act(ids, 'archive')}>Archiver</Button>
          {view === 'aside' ? <Button className="!px-1" onClick={() => act(ids, 'toInbox')}>À traiter</Button> : <Button className="!px-1" onClick={() => act(ids, 'toRead')}>À lire</Button>}
          <Button className="!px-1 !text-imp" onClick={() => act(ids, 'trash')}>Corbeille</Button>
          <Button className="!px-1 !text-imp" aria-label="Indésirable" onClick={() => act(ids, 'spam')}>Spam</Button>
        </div>
      )}

      <MailSheet msg={open} onClose={() => setOpen(null)} onAct={(ids, a, t) => void act(ids, a, t)} onRule={rule} onSender={setWho}
        onUnsubscribe={(m) => unsubscribe({ sender: m.sender, unsub: m.unsub, id: m.id, oneClick: m.oneClick })} />
      <SenderSheet sender={who} onClose={() => setWho(null)} onOpen={(m) => { setWho(null); setOpen(m) }} onAll={(s, a, k) => void cleanSender(s, a, k)} onRule={rule}
        onUnsubscribe={(m) => unsubscribe({ sender: m.sender, unsub: m.unsub, id: m.id, oneClick: m.oneClick })} />
      <MailHelp open={help} onClose={() => setHelp(false)} />
      <MailSettings open={settings} status={st} onClose={() => setSettings(false)} onChanged={() => void mailStatus().then(setSt).catch(() => {})} onFolders={(k) => { setSettings(false); setMapAcc(k) }} />
      <FolderMapSheet acc={mapAcc} onClose={closeMap} onSaved={() => {
        const again = retry.current
        retry.current = null
        setMapAcc(null)
        void mailStatus().then(setSt).catch(() => {})
        if (again) void act(again.ids, again.action)
      }} />
    </>
  )
}
