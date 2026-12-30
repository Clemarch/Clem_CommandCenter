/**
 * Un e-mail ouvert : le texte entier se charge tout seul (V0.34), mis en forme avec sa version d'origine (V0.39), toutes les décisions sont en haut
 * (les mêmes que dans la liste), puis la réponse rédigée par Jarvis (V0.36), les pièces jointes à ranger et la règle pour la suite.
 */
import { useEffect, useState } from 'react'
import { Sheet } from '../../ui/Sheet'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { suggestProject } from '../../domain/notes/organize'
import { CAT_LABEL, STATE_LABEL, fileMailAttachment, readMail, senderName, type MailAction, type MailAttachment, type MailMsg, type RuleKind } from '../../domain/mail'
import { MailActions } from './MailActions'
import { MailBody } from './MailBody'
import { ReplyBox } from './ReplyBox'

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} Mo` : `${Math.max(1, Math.round(n / 1024))} ko`)

export const RULE_LABEL: Record<RuleKind, string> = { important: 'Toujours à traiter', aside: 'Toujours à lire', ignore: 'Masquer' }

export function MailSheet({ msg, onClose, onAct, onRule, onUnsubscribe, onSender }: {
  msg: MailMsg | null
  onClose: () => void
  /** `target` : date de retour (Plus tard) ou consigne (Tâche…) */
  onAct: (ids: string[], action: MailAction, target?: string) => void
  onRule: (kind: RuleKind, pattern: string) => void
  onUnsubscribe?: (m: MailMsg) => void
  /** V0.34 : fiche de l'expéditeur (ses derniers e-mails) */
  onSender?: (sender: string) => void
}) {
  const [text, setText] = useState<{ id: string; text: string; html?: string; attachments: MailAttachment[]; offline?: boolean } | null>(null)
  const [filing, setFiling] = useState<MailAttachment | null>(null)
  const [saving, setSaving] = useState(false)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const { push } = useNav()
  const toast = useToast()
  const projects = useLiveQuery(() => db.projects.orderBy('order').filter((p) => !p.deletedAt && p.status !== 'done').toArray(), [], [])
  const suggested = msg ? suggestProject({ title: msg.subject, body: msg.snippet }, projects) : undefined
  const id = msg?.id

  // V0.34 : on ouvre un e-mail pour le lire : le texte entier arrive sans bouton à toucher
  useEffect(() => {
    if (!id) return
    let live = true
    setReading(true); setError(''); setFiling(null)
    readMail(id)
      .then((r) => { if (live) setText({ id, text: r.text, html: r.html, attachments: r.attachments ?? [], offline: r.offline }) })
      .catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'Lecture impossible') })
      .finally(() => { if (live) setReading(false) })
    return () => { live = false }
  }, [id])

  /** V0.31.1 : ranger une pièce jointe (billet, facture…) dans un projet, comme note avec le fichier. */
  const file = async (att: MailAttachment, projectId?: string) => {
    if (!msg) return
    setSaving(true); setError('')
    try {
      const r = await fileMailAttachment(msg, att, projectId)
      setFiling(null)
      const where = r.project?.name ?? projects.find((p) => p.id === projectId)?.name
      toast.show(`${att.name} rangé dans ${where ?? (r.doc ? 'les documents' : 'les notes')}`, { action: { label: 'Ouvrir', run: () => push(r.doc ? { kind: 'doc', id: r.attachmentId! } : { kind: 'note', id: r.noteId }) } })
    } catch (e) { setError(e instanceof Error ? e.message : 'Pièce jointe indisponible') } finally { setSaving(false) }
  }
  const close = () => { setText(null); setFiling(null); setError(''); onClose() }
  const shown = msg && text?.id === msg.id ? text : null

  return (
    <Sheet open={!!msg} onClose={close} title={msg?.subject || '(sans objet)'}>
      {msg && (
        <div className="space-y-2.5 pb-2">
          <div className="px-1 text-[13px] text-ink-3">
            {onSender
              ? <button className="font-semibold text-accent" onClick={() => { const s = msg.sender; close(); onSender(s) }}>{senderName(msg.from)} ›</button>
              : <span className="font-semibold text-ink-2">{senderName(msg.from)}</span>}
            {' '}· {msg.box} · {new Date(msg.at).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
            <span className="block">{msg.sender} · {CAT_LABEL[msg.cat]}{msg.state !== 'new' ? ` · ${STATE_LABEL[msg.state]}${msg.folder ? ` (${msg.folder})` : ''}` : ''}</span>
            {msg.why && <span className="block">Pourquoi ici : {msg.why}</span>}
          </div>
          <MailActions msg={msg}
            onAct={(action, target) => { const mid = msg.id; close(); onAct([mid], action, target) }}
            onUnsubscribe={onUnsubscribe ? () => { const m = msg; close(); onUnsubscribe(m) } : undefined} />
          {shown?.offline && <p className="px-1 text-[12.5px] text-ink-3">Hors ligne : copie gardée sur cet iPhone</p>}
          {shown ? (
            <MailBody key={shown.id} text={shown.text} html={shown.html} />
          ) : (
            <div className="rounded-xl bg-bg-2 p-3 text-[14px] text-ink-2">
              {msg.snippet}{msg.snippet.length >= 299 ? '…' : ''}
              {reading && <span className="mt-1 block text-[12.5px] text-ink-3">Chargement du message entier…</span>}
            </div>
          )}
          {error && <p className="px-1 text-[13px] text-imp">{error}</p>}
          {!reading && <ReplyBox key={msg.id} msg={msg} text={shown?.text || msg.snippet} onSent={(until) => { const mid = msg.id; close(); onAct([mid], 'wait', until) }} />}
          {shown && shown.attachments.length > 0 && (
            <div className="space-y-1.5">
              <p className="px-1 text-[13px] text-ink-3">Pièces jointes</p>
              {shown.attachments.map((a) => (
                <div key={a.index} className="rounded-xl bg-bg-2 p-2.5">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 wrap-anywhere text-[14px]">📎 {a.name} <span className="text-ink-3">· {kb(a.size)}</span></span>
                    <button className="shrink-0 rounded-full bg-accent/12 px-3 py-1.5 text-[13px] font-semibold text-accent disabled:opacity-50" disabled={saving} onClick={() => setFiling(filing?.index === a.index ? null : a)}>Ranger…</button>
                  </div>
                  {filing?.index === a.index && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {suggested && <button className="rounded-full bg-accent px-3 py-1.5 text-[13px] font-semibold text-accent-ink" disabled={saving} onClick={() => file(a, suggested.id)}>{suggested.emoji ?? '📁'} {suggested.name}</button>}
                      {projects.filter((p) => p.id !== suggested?.id).slice(0, 12).map((p) => <button key={p.id} className="rounded-full bg-bg-3 px-3 py-1.5 text-[13px]" disabled={saving} onClick={() => file(a, p.id)}>{p.emoji ?? '📁'} {p.name}</button>)}
                      <button className="rounded-full bg-bg-3 px-3 py-1.5 text-[13px]" disabled={saving} onClick={() => file(a)}>{/pdf|^image|\.(?:png|jpe?g|heic)\b/i.test(`${a.type} ${a.name}`) ? 'Jarvis choisit' : 'Dans les notes, sans projet'}</button>
                      {saving && <span className="px-1 py-1.5 text-[13px] text-ink-3">Je range…</span>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          <p className="px-1 pt-1 text-[12px] text-ink-3">Règle pour la suite (sans IA, 0 €) : tout ce qui vient de « {msg.sender} » sera…</p>
          <div className="grid grid-cols-3 gap-1.5 text-[12.5px]">
            {(['important', 'aside', 'ignore'] as const).map((k) => (
              <button key={k} className="flex min-h-[40px] items-center justify-center rounded-xl bg-bg-3 px-1 active:opacity-70" onClick={() => { const s = msg.sender; close(); onRule(k, s) }}>{RULE_LABEL[k]}</button>
            ))}
          </div>
        </div>
      )}
    </Sheet>
  )
}
