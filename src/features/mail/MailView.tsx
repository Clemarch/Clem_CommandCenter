/**
 * Tri des e-mails (V0.29.1) : pas une app de lecture (tu gardes Mail), seulement l'état des boîtes,
 * ce que Jarvis a tiré des messages utiles, tes règles de tri, et le filet de sécurité des messages mis de côté.
 */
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

export function MailView() {
  const { pop, push } = useNav()
  const toast = useToast()
  const [showAside, setShowAside] = useState(false)
  const [st, setSt] = useState<MailStatus | null>(null)
  const [rules, setRules] = useState<MailRules | null>(null)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState<{ from: string; subject: string; aside?: AsideMail; item?: InboxItem } | null>(null)
  const [newRule, setNewRule] = useState<{ kind: RuleKind; text: string } | null>(null)
  const aside = useLiveQuery(async () => ((await db.meta.get('mailAside'))?.value as AsideMail[] | undefined) ?? [], [], [] as AsideMail[])
  const mails = useLiveQuery(() => db.inbox.filter((i) => (i.text ?? '').startsWith(MAIL_PREFIX)).reverse().sortBy('createdAt'), [], [] as InboxItem[])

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

  const boxes = st?.boxes ?? []

  return (
    <>
      <Header title="Tri des e-mails" kicker={st?.configured ? `${boxes.length || 1} boîte${boxes.length > 1 ? 's' : ''} · relève toutes les 15 min` : 'Aucune boîte connectée'} onBack={pop}
        right={st?.configured ? <Button variant="ghost" className="text-[14px]" disabled={busy} onClick={check}>{busy ? 'Relève…' : 'Relever'}</Button> : undefined} />
      <div className="px-4">
        {st && !st.configured && (
          <div className="card p-4 text-[14px] text-ink-2">Aucune boîte connectée. Ajoute tes adresses (La Poste, iCloud…) en suivant le guide e-mails : deux secrets par boîte dans Cloudflare. Le bouton Relever apparaît ici dès qu’une boîte est connectée.</div>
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

        <SectionTitle count={mails.length}>Ce que Jarvis en a tiré</SectionTitle>
        <div className="card px-1">
          {mails.length === 0 && <Empty>Les e-mails qui demandent quelque chose (colis, billet, rendez-vous, facture, message d’une personne) deviennent ici une tâche, un événement ou une note.</Empty>}
          {mails.slice(0, 20).map((it) => {
            const h = mailHead(it.text ?? '')!
            return (
              <button key={it.id} className="block w-full border-b border-line px-3 py-2.5 text-left last:border-0" onClick={() => (it.status === 'new' ? push({ kind: 'inbox' }) : setOpen({ from: h.from, subject: h.subject, item: it }))}>
                <span className="block truncate text-[15px]">{h.subject || '(sans objet)'}</span>
                <span className={`block truncate text-[12.5px] ${it.status === 'new' ? 'text-urg' : 'text-ink-3'}`}>{it.status === 'new' ? (it.aiPlan ? 'À valider dans l’Inbox' : 'En attente dans l’Inbox') : (it.aiPlan?.say ?? 'Traité')}{' · '}{ago(it.createdAt)}{h.box ? ` · ${h.box}` : ''}</span>
              </button>
            )
          })}
        </div>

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

        <SectionTitle count={aside.length}>Mis de côté sans IA</SectionTitle>
        <div className="card p-3">
          <p className="text-[13px] text-ink-2">Newsletters, notifications et pubs : Cockpit ne les analyse pas. Si un message important a été mis de côté par erreur, fais-le analyser et crée une règle pour la suite.</p>
          {aside.length > 0 && <button className="mt-2 text-[13.5px] text-accent" onClick={() => setShowAside((v) => !v)}>{showAside ? 'Masquer' : `Voir les ${Math.min(aside.length, 50)} derniers`}</button>}
          {showAside && aside.slice(0, 50).map((m) => (
            <button key={m.id} className="block w-full border-t border-line py-2 text-left" onClick={() => setOpen({ from: m.from, subject: m.subject, aside: m })}>
              <span className="block truncate text-[14px]">{m.subject || '(sans objet)'}</span>
              <span className="block truncate text-[12px] text-ink-3">{m.from} · {ago(m.at)}</span>
            </button>
          ))}
        </div>
      </div>

      <Sheet open={!!open} onClose={() => setOpen(null)} title={open?.subject || 'E-mail'}>
        {open && (
          <div className="space-y-2 pb-2">
            <p className="px-1 text-[13px] text-ink-3">{open.from}</p>
            {open.item?.aiPlan?.say && <p className="px-1 text-[14px] text-ink-2">{open.item.aiPlan.say}</p>}
            {open.aside && <Button variant="primary" className="w-full" onClick={() => analyse(open.aside!)}>Analyser avec Jarvis</Button>}
            {open.item && open.item.status === 'new' && <Button variant="primary" className="w-full" onClick={() => { setOpen(null); push({ kind: 'inbox' }) }}>Voir dans l’Inbox</Button>}
            <div className="grid grid-cols-3 gap-1.5 text-[13px]">
              {(['important', 'aside', 'ignore'] as const).map((k) => (
                <Button key={k} className="!px-1" onClick={() => { const p = senderKey(open.from); setOpen(null); void rule(k, p) }}>{RULE_LABEL[k]}</Button>
              ))}
            </div>
            <p className="px-1 text-[12px] text-ink-3">La règle vaut pour « {senderKey(open.from)} », dès la prochaine relève.</p>
            {open.aside && <Button variant="ghost" className="w-full" onClick={async () => { const m = open.aside!; setOpen(null); await removeAside(m.id); toast.show('Retiré') }}>Retirer de la liste</Button>}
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
