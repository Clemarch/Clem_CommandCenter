/** Courrier (V0.29) : ce que Jarvis a compris de tes e-mails, ce qui est mis de côté sans IA, et tes règles de tri. */
import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { InboxItem } from '../../db/types'
import { Header, Button, Empty, SectionTitle } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { syncNow } from '../../bridge/mailbox'
import { runPendingJarvisInbox } from '../../domain/jarvis/run'
import { ago } from '../../lib/format'
import { addRule, analyseAside, checkMail, getRules, mailHead, mailStatus, MAIL_PREFIX, removeAside, saveRules, senderKey, type AsideMail, type MailRules, type MailStatus, type RuleKind } from '../../domain/mail'

const RULE_LABEL: Record<RuleKind, string> = { important: 'Toujours pour Jarvis', aside: 'Toujours de côté', ignore: 'Ignorer' }
const RULE_HINT: Record<RuleKind, string> = {
  important: 'Analysés par Jarvis même s’ils ressemblent à une newsletter (ta banque, ton école, ton transporteur…).',
  aside: 'Gardés ici sans IA : tu les lis quand tu veux.',
  ignore: 'Jamais relevés dans le Cockpit.',
}
type Tab = 'jarvis' | 'aside'

export function MailView() {
  const { pop, push } = useNav()
  const toast = useToast()
  const [tab, setTab] = useState<Tab>('jarvis')
  const [st, setSt] = useState<MailStatus | null>(null)
  const [rules, setRules] = useState<MailRules | null>(null)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState<{ from: string; subject: string; aside?: AsideMail; item?: InboxItem } | null>(null)
  const [newRule, setNewRule] = useState<{ kind: RuleKind; text: string } | null>(null)
  const aside = useLiveQuery(async () => ((await db.meta.get('mailAside'))?.value as AsideMail[] | undefined) ?? [], [], [] as AsideMail[])
  const mails = useLiveQuery(() => db.inbox.filter((i) => (i.text ?? '').startsWith(MAIL_PREFIX)).reverse().sortBy('createdAt'), [], [] as InboxItem[])
  const [q, setQ] = useState('')

  useEffect(() => {
    void mailStatus().then(setSt).catch(() => setSt(null))
    void getRules().then(setRules).catch(() => setRules(null))
  }, [])

  const check = async () => {
    setBusy(true)
    try {
      const r = await checkMail()
      await syncNow()
      toast.show(r.error ? `Relève : ${r.error}` : `${r.read ?? 0} lus · ${r.kept ?? 0} pour Jarvis · ${r.aside ?? 0} de côté`)
      setSt(await mailStatus())
    } catch (e) { toast.show(e instanceof Error ? e.message : 'Relève impossible') } finally { setBusy(false) }
  }
  const rule = async (kind: RuleKind, pattern: string) => {
    try { setRules(await addRule(kind, pattern)); toast.show(`${RULE_LABEL[kind]} : ${pattern}`) } catch (e) { toast.show(e instanceof Error ? e.message : 'Règle non enregistrée') }
  }
  const dropRule = async (kind: RuleKind, pattern: string) => {
    if (!rules) return
    try { setRules(await saveRules({ ...rules, [kind]: rules[kind].filter((x) => x !== pattern) })) } catch (e) { toast.show(e instanceof Error ? e.message : 'Échec') }
  }
  const analyse = async (m: AsideMail) => {
    setOpen(null)
    await analyseAside(m.id)
    toast.show('Envoyé à Jarvis')
    const [r] = await runPendingJarvisInbox()
    if (r) toast.show(r.message, { undo: r.undo, action: r.screen ? { label: 'Ouvrir', run: () => push(r.screen!) } : undefined })
  }

  const match = (s: string) => !q.trim() || s.toLowerCase().includes(q.trim().toLowerCase())
  const shownAside = aside.filter((m) => match(`${m.from} ${m.subject} ${m.snippet}`))
  const shownMails = mails.filter((m) => match(m.text ?? ''))
  const boxes = st?.boxes ?? []

  return (
    <>
      <Header title="Courrier" kicker={st?.configured ? `${boxes.length || 1} boîte${boxes.length > 1 ? 's' : ''} · relève toutes les 15 min` : 'E-mails'} onBack={pop}
        right={st?.configured ? <Button variant="ghost" className="text-[14px]" disabled={busy} onClick={check}>{busy ? 'Relève…' : 'Relever'}</Button> : undefined} />
      <div className="px-4">
        {st && !st.configured && (
          <div className="card p-4 text-[14px] text-ink-2">Aucune boîte connectée. Ajoute tes adresses (Gmail, La Poste, iCloud…) en suivant le guide « E-mails » de la doc Jarvis : deux secrets par boîte dans Cloudflare.</div>
        )}
        {boxes.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {boxes.map((b) => (
              <span key={b.box + (b.user ?? '')} className={`rounded-full px-2.5 py-1 text-[12px] ${b.error ? 'bg-imp/10 text-imp' : 'bg-bg-3 text-ink-2'}`} title={b.error ?? b.user}>
                {b.error ? '⚠️ ' : ''}{b.box}{b.at ? ` · ${ago(b.at)}` : ''}
              </span>
            ))}
          </div>
        )}
        {st?.error && <p className="mt-2 text-[13px] text-imp">Dernière erreur : {st.error}</p>}

        <div className="mt-3 grid grid-cols-2 gap-1 rounded-xl bg-bg-3 p-1 text-[14px]">
          {(['jarvis', 'aside'] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`rounded-lg py-1.5 font-semibold ${tab === t ? 'bg-bg-2 shadow-sm' : 'text-ink-3'}`}>
              {t === 'jarvis' ? `Pour Jarvis (${mails.length})` : `De côté (${aside.length})`}
            </button>
          ))}
        </div>
        <input className="field mt-2" placeholder="Chercher un expéditeur, un objet…" value={q} onChange={(e) => setQ(e.target.value)} />

        {tab === 'jarvis' ? (
          <div className="card mt-3 px-1">
            {shownMails.length === 0 && <Empty>Les e-mails importants arrivent ici, compris par Jarvis : colis, billets, rendez-vous, factures, messages de vraies personnes.</Empty>}
            {shownMails.slice(0, 60).map((it) => {
              const h = mailHead(it.text ?? '')!
              return (
                <button key={it.id} className="block w-full border-b border-line px-3 py-3 text-left last:border-0" onClick={() => setOpen({ from: h.from, subject: h.subject, item: it })}>
                  <span className="flex items-baseline justify-between gap-2"><span className="truncate text-[13px] text-ink-3">{h.from}</span><span className="shrink-0 text-[12px] text-ink-3">{ago(it.createdAt)}</span></span>
                  <span className="block truncate text-[15.5px] font-semibold">{h.subject || '(sans objet)'}</span>
                  <span className={`text-[12.5px] ${it.status === 'new' ? 'text-urg' : 'text-ok'}`}>{it.status === 'new' ? (it.aiPlan ? 'Proposition à valider dans l’Inbox' : 'En attente dans l’Inbox') : 'Traité par Jarvis'}{h.box ? ` · ${h.box}` : ''}</span>
                </button>
              )
            })}
          </div>
        ) : (
          <div className="card mt-3 px-1">
            {shownAside.length === 0 && <Empty>Newsletters, notifications et pubs arrivent ici, sans IA. Rien ne se perd, rien ne coûte.</Empty>}
            {shownAside.slice(0, 80).map((m) => (
              <button key={m.id} className="block w-full border-b border-line px-3 py-3 text-left last:border-0" onClick={() => setOpen({ from: m.from, subject: m.subject, aside: m })}>
                <span className="flex items-baseline justify-between gap-2"><span className="truncate text-[13px] text-ink-3">{m.from}</span><span className="shrink-0 text-[12px] text-ink-3">{ago(m.at)}</span></span>
                <span className="block truncate text-[15.5px]">{m.subject || '(sans objet)'}</span>
                <span className="line-clamp-2 text-[13px] text-ink-3">{m.snippet}</span>
              </button>
            ))}
          </div>
        )}

        <SectionTitle>Tes règles de tri</SectionTitle>
        {!rules && <Empty>Règles indisponibles (boîte aux lettres injoignable ou pas encore à jour).</Empty>}
        {rules && (['important', 'aside', 'ignore'] as const).map((k) => (
          <div key={k} className="card mb-2 p-3">
            <div className="flex items-center justify-between"><span className="text-[14px] font-semibold">{RULE_LABEL[k]}</span><button className="text-[13px] text-accent" onClick={() => setNewRule({ kind: k, text: '' })}>＋ Ajouter</button></div>
            <p className="text-[12px] text-ink-3">{RULE_HINT[k]}</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {rules[k].length === 0 && <span className="text-[12.5px] text-ink-3">Aucune</span>}
              {rules[k].map((p) => <button key={p} className="rounded-full bg-bg-3 px-2.5 py-1 text-[12.5px]" onClick={() => dropRule(k, p)}>{p} ✕</button>)}
            </div>
          </div>
        ))}
      </div>

      <Sheet open={!!open} onClose={() => setOpen(null)} title={open?.subject || 'E-mail'}>
        {open && (
          <div className="space-y-2 pb-2">
            <p className="px-1 text-[13px] text-ink-3">{open.from}</p>
            {open.aside && <p className="px-1 text-[14px] text-ink-2">{open.aside.snippet}</p>}
            {open.item?.aiPlan?.say && <p className="px-1 text-[14px] text-ink-2">{open.item.aiPlan.say}</p>}
            {open.aside && <Button variant="primary" className="w-full" onClick={() => analyse(open.aside!)}>Analyser avec Jarvis</Button>}
            {open.item && open.item.status === 'new' && <Button variant="primary" className="w-full" onClick={() => { setOpen(null); push({ kind: 'inbox' }) }}>Voir dans l’Inbox</Button>}
            <div className="grid grid-cols-3 gap-1.5 text-[13px]">
              {(['important', 'aside', 'ignore'] as const).map((k) => (
                <Button key={k} className="!px-1" onClick={() => { const p = senderKey(open.from); setOpen(null); void rule(k, p) }}>{RULE_LABEL[k]}</Button>
              ))}
            </div>
            <p className="px-1 text-[12px] text-ink-3">La règle vaut pour « {senderKey(open.from)} », dès la prochaine relève.</p>
            {open.aside && <Button variant="ghost" className="w-full" onClick={async () => { const m = open.aside!; setOpen(null); await removeAside(m.id); toast.show('Retiré du Courrier') }}>Retirer</Button>}
          </div>
        )}
      </Sheet>
      <Sheet open={!!newRule} onClose={() => setNewRule(null)} title={newRule ? RULE_LABEL[newRule.kind] : ''}>
        {newRule && (
          <form className="space-y-2 pb-2" onSubmit={(e) => { e.preventDefault(); const t = newRule.text.trim(); if (t.length >= 2) { setNewRule(null); void rule(newRule.kind, t) } }}>
            <input autoFocus className="field" placeholder="Adresse, domaine (amazon.fr) ou mot de l’objet" value={newRule.text} onChange={(e) => setNewRule({ ...newRule, text: e.target.value })} />
            <Button variant="primary" type="submit" className="w-full" disabled={newRule.text.trim().length < 2}>Ajouter</Button>
          </form>
        )}
      </Sheet>
    </>
  )
}
