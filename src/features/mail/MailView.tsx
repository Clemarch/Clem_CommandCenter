/**
 * Centre e-mails (V0.31) : toutes tes boîtes au même endroit, pour décider vite.
 * Tu vois chaque message (expéditeur, objet, extrait), tu le lis si besoin, puis tu choisis :
 * Jarvis (tâche, événement, note, liste), archive, corbeille, dossier, ou rien à faire.
 * Le ménage se fait par lot (sélection) ou par expéditeur, avec une règle pour la suite.
 */
import { useCallback, useEffect, useState } from 'react'
import { Header, Button, Empty, SectionTitle } from '../../ui/primitives'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { syncNow } from '../../bridge/mailbox'
import { runPendingJarvisInbox } from '../../domain/jarvis/run'
import {
  actMail, actSender, addRule, boxHealth, CAT_LABEL, probeMail, cachedMail, checkMail, groupByDay, listMail, mailStatus, senderName, STATE_LABEL,
  type MailAction, type MailList, type MailMsg, type MailStatus, type MailView as View, type RuleKind,
} from '../../domain/mail'
import { MailSheet, RULE_LABEL } from './MailSheet'
import { MailSettings } from './MailSettings'

const VIEWS: Array<{ id: View; label: string }> = [
  { id: 'todo', label: 'À décider' },
  { id: 'important', label: 'Importants' },
  { id: 'aside', label: 'De côté' },
  { id: 'done', label: 'Traités' },
]
const ACTION_DONE: Record<MailAction, string> = { trash: 'À la corbeille', archive: 'Archivé', move: 'Rangé', seen: 'Marqué lu', analyse: 'Envoyé à Jarvis', keep: 'Rien à faire', restore: 'Remis à décider' }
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
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [settings, setSettings] = useState(false)

  const load = useCallback(async (v: View) => {
    setLoading(true)
    try { setData(await listMail(v)); setOffline('') } catch (e) {
      const cached = await cachedMail(v)
      if (cached) setData(cached)
      setOffline(e instanceof Error ? e.message : 'Hors ligne')
    } finally { setLoading(false) }
  }, [])
  // V0.31.1 : état réel des boîtes à l'ouverture (connexion testée, pas seulement la dernière relève), puis chaque minute
  useEffect(() => {
    let alive = true
    const probe = () => probeMail().then((r) => { if (alive) setSt(r) }).catch(() => {})
    void mailStatus().then((r) => { if (alive) setSt(r) }).catch(() => setSt(null)).then(probe)
    const iv = window.setInterval(() => { if (document.visibilityState === 'visible') void probe() }, 60_000)
    return () => { alive = false; window.clearInterval(iv) }
  }, [])
  useEffect(() => { setPicked(new Set()); void load(view) }, [view, load])

  const check = async () => {
    setBusy(true)
    try {
      const r = await checkMail()
      toast.show(r.error ? `Relève : ${r.error}` : `${r.read ?? 0} nouveau${(r.read ?? 0) > 1 ? 'x' : ''} · ${r.kept ?? 0} pour Jarvis`)
      setSt(await mailStatus())
      await load(view)
      if (r.kept) await afterJarvis()
    } catch (e) { toast.show(e instanceof Error ? e.message : 'Relève impossible') } finally { setBusy(false) }
  }
  /** Les messages partis vers Jarvis arrivent par la synchro, puis sont compris tout de suite. */
  const afterJarvis = async () => {
    await syncNow()
    const [r] = await runPendingJarvisInbox()
    if (r) toast.show(r.message, { undo: r.undo, action: r.screen ? { label: 'Ouvrir', run: () => push(r.screen!) } : undefined })
  }
  const act = async (ids: string[], action: MailAction, folder?: string) => {
    if (!ids.length) return
    // Optimiste : la ligne disparaît de la vue tout de suite
    setData((d) => (d ? { ...d, messages: d.messages.filter((m) => !ids.includes(m.id) || action === 'seen'), counts: d.counts } : d))
    setPicked(new Set()); setSelecting(false)
    try {
      const r = await actMail(ids, action, folder)
      toast.show(r.failed.length ? `${r.done.length} fait${r.done.length > 1 ? 's' : ''}, ${r.failed.length} en échec : ${r.failed[0].error}` : `${ACTION_DONE[action]}${ids.length > 1 ? ` (${ids.length})` : ''}`)
      if (action === 'analyse' && r.done.length) await afterJarvis()
    } catch (e) { toast.show(e instanceof Error ? e.message : 'Action impossible') }
    await load(view)
  }
  const rule = async (kind: RuleKind, pattern: string) => {
    try { await addRule(kind, pattern); toast.show(`${RULE_LABEL[kind]} : ${pattern}`) } catch (e) { toast.show(e instanceof Error ? e.message : 'Règle non enregistrée') }
  }
  const cleanSender = async (sender: string, action: 'trash' | 'archive', ruleKind?: RuleKind) => {
    try {
      const r = await actSender(sender, action, ruleKind)
      toast.show(`${r.done.length} message${r.done.length > 1 ? 's' : ''} ${action === 'trash' ? 'à la corbeille' : 'archivé' + (r.done.length > 1 ? 's' : '')}${ruleKind ? ` · ${RULE_LABEL[ruleKind].toLowerCase()} à l’avenir` : ''}`)
    } catch (e) { toast.show(e instanceof Error ? e.message : 'Ménage impossible') }
    await load(view)
  }
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const boxes = st?.boxes ?? []
  const messages = data?.messages ?? []
  const counts = data?.counts
  const ids = [...picked]

  const row = (m: MailMsg) => (
    <div key={m.id} className="flex items-stretch border-b border-line last:border-0">
      {selecting && (
        <button aria-label={picked.has(m.id) ? 'Désélectionner' : 'Sélectionner'} onClick={() => toggle(m.id)} className="tap flex w-10 shrink-0 items-center justify-center">
          <span className={`flex h-[22px] w-[22px] items-center justify-center rounded-full border-2 ${picked.has(m.id) ? 'border-accent bg-accent text-white' : 'border-ink-3'}`}>{picked.has(m.id) && '✓'}</span>
        </button>
      )}
      <button className={`min-w-0 flex-1 py-2.5 text-left ${selecting ? 'pr-3' : 'px-3'}`} onClick={() => (selecting ? toggle(m.id) : setOpen(m))}>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${m.seen ? 'opacity-0' : CAT_DOT[m.cat]}`} />
          <span className={`min-w-0 flex-1 truncate text-[15px] ${m.seen ? '' : 'font-semibold'}`}>{senderName(m.from)}</span>
          <span className="shrink-0 text-[12px] text-ink-3">{new Date(m.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</span>
        </span>
        <span className="block truncate pl-3.5 text-[14px]">{m.subject || '(sans objet)'}</span>
        <span className="block truncate pl-3.5 text-[12.5px] text-ink-3">
          {m.box} · {m.state === 'new' ? CAT_LABEL[m.cat] : STATE_LABEL[m.state]}{m.snippet ? ` · ${m.snippet}` : ''}
        </span>
      </button>
    </div>
  )

  return (
    <>
      <Header title="E-mails" kicker={counts ? `${counts.todo} à décider · ${counts.important} important${counts.important > 1 ? 's' : ''}` : st?.configured === false ? 'Aucune boîte connectée' : 'Tes boîtes'} onBack={pop}
        right={<>
          {st?.configured && <Button variant="ghost" className="text-[14px]" disabled={busy} onClick={check}>{busy ? 'Relève…' : 'Relever'}</Button>}
          <Button variant="ghost" className="text-[14px]" onClick={() => setSettings(true)} aria-label="Réglages des e-mails">⚙︎</Button>
        </>} />
      <div className="px-4 pb-28">
        {st && !st.configured && (
          <div className="card space-y-2 p-4 text-[14px] text-ink-2">
            <p>Aucune boîte connectée. Ajoute La Poste et iCloud (deux secrets chacune dans Cloudflare), et ta boîte d’école avec « Connecter un compte Google » : tout est dans le guide e-mails.</p>
            <Button className="w-full" onClick={() => setSettings(true)}>Connecter une boîte</Button>
          </div>
        )}
        {boxes.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {boxes.map((b) => {
              const h = boxHealth(b)
              return (
                <button key={b.key} aria-label={`${b.box} : ${h.label}`} onClick={() => toast.show(h.detail)} className={`rounded-full px-2.5 py-1 text-[12px] ${h.tone === 'bad' ? 'bg-imp/10 text-imp' : h.tone === 'warn' ? 'bg-[#ff9500]/12 text-[#c76f00]' : 'bg-bg-3 text-ink-2'}`}>
                  {h.dot} {b.box} · {h.label}
                </button>
              )
            })}
          </div>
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
            <button key={v.id} role="tab" aria-selected={view === v.id} className={`flex-1 shrink-0 rounded-lg px-2 py-1.5 ${view === v.id ? 'bg-bg-1 font-semibold shadow-sm' : 'text-ink-2'}`} onClick={() => setView(v.id)}>
              {v.label}{counts && v.id !== 'done' ? ` ${counts[v.id]}` : ''}
            </button>
          ))}
        </div>

        {(view === 'todo' || view === 'aside') && (data?.senders.length ?? 0) > 0 && (
          <>
            <SectionTitle count={data!.senders.length}>Ménage rapide</SectionTitle>
            <div className="card px-3">
              {data!.senders.slice(0, 6).map((s) => (
                <div key={s.sender} className="flex items-center gap-2 border-b border-line py-2.5 last:border-0">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14.5px]">{senderName(s.name)}</div>
                    <div className="truncate text-[12px] text-ink-3">{s.n} messages · {s.sender}{s.unsub ? ' · ' : ''}{s.unsub && <a className="text-urg" href={s.unsub} target="_blank" rel="noreferrer noopener">se désabonner</a>}</div>
                  </div>
                  <Button className="!px-2.5 text-[13px]" onClick={() => cleanSender(s.sender, 'archive', 'aside')}>Archiver</Button>
                  <Button className="!px-2.5 text-[13px] !text-imp" onClick={() => cleanSender(s.sender, 'trash', 'aside')}>Corbeille</Button>
                </div>
              ))}
            </div>
            <p className="mt-1 px-1 text-[12px] text-ink-3">Archiver ou Corbeille agit sur tous ses messages encore dans la boîte, et les met de côté à l’avenir (sans IA).</p>
          </>
        )}

        <SectionTitle count={messages.length} right={messages.length > 0 && <button className="tap -my-3 text-[14px] text-accent" onClick={() => { setSelecting((v) => !v); setPicked(new Set()) }}>{selecting ? 'Terminé' : 'Sélectionner'}</button>}>
          {VIEWS.find((v) => v.id === view)!.label}
        </SectionTitle>
        {selecting && messages.length > 0 && (
          <button className="mb-2 px-1 text-[13px] text-accent" onClick={() => setPicked(picked.size === messages.length ? new Set() : new Set(messages.map((m) => m.id)))}>{picked.size === messages.length ? 'Tout désélectionner' : 'Tout sélectionner'}</button>
        )}
        {loading && !data && <Empty>Chargement…</Empty>}
        {data && messages.length === 0 && (
          <Empty>{view === 'todo' ? 'Rien à décider. Les nouveaux messages arrivent ici à chaque relève (toutes les 15 minutes).' : view === 'done' ? 'Rien de traité ces 90 derniers jours.' : 'Aucun message ici.'}</Empty>
        )}
        {groupByDay(messages).map((g) => (
          <div key={g.day}>
            <div className="mt-3 mb-1 px-1 text-[12.5px] font-semibold text-ink-3 uppercase">{g.day}</div>
            <div className="card">{g.messages.map(row)}</div>
          </div>
        ))}
      </div>

      {selecting && picked.size > 0 && (
        <div className="fixed inset-x-3 bottom-24 z-30 grid grid-cols-4 gap-1.5 rounded-2xl bg-bg-1 p-2 text-[13px] shadow-lg">
          <Button className="!px-1" onClick={() => act(ids, 'analyse')}>Jarvis</Button>
          <Button className="!px-1" onClick={() => act(ids, 'archive')}>Archiver</Button>
          <Button className="!px-1" onClick={() => act(ids, 'seen')}>Lu</Button>
          <Button className="!px-1 !text-imp" onClick={() => act(ids, 'trash')}>Corbeille</Button>
        </div>
      )}

      <MailSheet msg={open} onClose={() => setOpen(null)} onAct={act} onRule={rule} />
      <MailSettings open={settings} status={st} onClose={() => setSettings(false)} onChanged={() => void mailStatus().then(setSt).catch(() => {})} />
    </>
  )
}
