/** Un e-mail ouvert (V0.31) : le lire en entier, puis décider (Jarvis, archive, corbeille, dossier, règle). */
import { useState } from 'react'
import { Button } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { suggestProject } from '../../domain/notes/organize'
import { CAT_LABEL, STATE_LABEL, fileMailAttachment, snoozeChoices, mailFolders, readMail, senderName, type MailAction, type MailAttachment, type MailFolder, type MailMsg, type RuleKind } from '../../domain/mail'

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} Mo` : `${Math.max(1, Math.round(n / 1024))} ko`)

export const RULE_LABEL: Record<RuleKind, string> = { important: 'Toujours à traiter', aside: 'Toujours à lire', ignore: 'Masquer' }

export function MailSheet({ msg, onClose, onAct, onRule, onUnsubscribe }: {
  msg: MailMsg | null
  onClose: () => void
  onAct: (ids: string[], action: MailAction, folder?: string) => void
  onRule: (kind: RuleKind, pattern: string) => void
  /** V0.32 : désabonnement en un geste (sinon la page de l'expéditeur s'ouvre) */
  onUnsubscribe?: (m: MailMsg) => void
}) {
  const [text, setText] = useState<{ id: string; text: string; attachments: MailAttachment[] } | null>(null)
  const [filing, setFiling] = useState<MailAttachment | null>(null)
  const [saving, setSaving] = useState(false)
  const { push } = useNav()
  const toast = useToast()
  const projects = useLiveQuery(() => db.projects.orderBy('order').filter((p) => !p.deletedAt && p.status !== 'done').toArray(), [], [])
  const suggested = msg ? suggestProject({ title: msg.subject, body: msg.snippet }, projects) : undefined
  /** V0.31.1 : ranger une pièce jointe (billet, facture…) dans un projet, comme note avec le fichier. */
  const file = async (att: MailAttachment, projectId?: string) => {
    if (!msg) return
    setSaving(true); setError('')
    try {
      const r = await fileMailAttachment(msg, att, projectId)
      setFiling(null)
      const where = projects.find((p) => p.id === projectId)?.name
      toast.show(`${att.name} rangé${where ? ` dans ${where}` : ' dans les notes'}`, { action: { label: 'Ouvrir', run: () => push({ kind: 'note', id: r.noteId }) } })
    } catch (e) { setError(e instanceof Error ? e.message : 'Pièce jointe indisponible') } finally { setSaving(false) }
  }
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const [folders, setFolders] = useState<MailFolder[] | null>(null)
  const [later, setLater] = useState(false)
  const close = () => { setText(null); setFolders(null); setFiling(null); setLater(false); setError(''); onClose() }
  const act = (action: MailAction, folder?: string) => { if (!msg) return; const id = msg.id; close(); onAct([id], action, folder) }
  const read = async () => {
    if (!msg) return
    setReading(true); setError('')
    try { const r = await readMail(msg.id); setText({ id: msg.id, text: r.text, attachments: r.attachments ?? [] }) } catch (e) { setError(e instanceof Error ? e.message : 'Lecture impossible') } finally { setReading(false) }
  }
  const pickFolder = async () => {
    if (!msg) return
    setError('')
    try { setFolders((await mailFolders(msg.acc)).folders) } catch (e) { setError(e instanceof Error ? e.message : 'Dossiers indisponibles') }
  }
  const inBox = msg ? ['new', 'sent', 'kept'].includes(msg.state) : false

  return (
    <Sheet open={!!msg} onClose={close} title={msg?.subject || '(sans objet)'}>
      {msg && (
        <div className="space-y-2.5 pb-2">
          <div className="px-1 text-[13px] text-ink-3">
            <span className="font-semibold text-ink-2">{senderName(msg.from)}</span> · {msg.box} · {new Date(msg.at).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
            <span className="block">{CAT_LABEL[msg.cat]}{msg.state !== 'new' ? ` · ${STATE_LABEL[msg.state]}${msg.folder ? ` (${msg.folder})` : ''}` : ''}</span>
            {msg.why && <span className="block">Pourquoi ici : {msg.why}</span>}
          </div>
          {text?.id === msg.id ? (
            <div className="max-h-[45vh] overflow-y-auto rounded-xl bg-bg-2 p-3 text-[14px] whitespace-pre-wrap text-ink-2">{text.text || '(message vide)'}</div>
          ) : (
            <>
              {msg.snippet && <p className="px-1 text-[14px] text-ink-2">{msg.snippet}{msg.snippet.length >= 299 ? '…' : ''}</p>}
              <Button className="w-full" disabled={reading} onClick={read}>{reading ? 'Lecture…' : 'Lire le message'}</Button>
            </>
          )}
          {text?.id === msg.id && text.attachments.length > 0 && (
            <div className="space-y-1.5">
              <p className="px-1 text-[13px] text-ink-3">Pièces jointes</p>
              {text.attachments.map((a) => (
                <div key={a.index} className="rounded-xl bg-bg-2 p-2.5">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[14px]">📎 {a.name} <span className="text-ink-3">· {kb(a.size)}</span></span>
                    <button className="shrink-0 rounded-full bg-accent/12 px-3 py-1.5 text-[13px] font-semibold text-accent disabled:opacity-50" disabled={saving} onClick={() => setFiling(filing?.index === a.index ? null : a)}>Ranger…</button>
                  </div>
                  {filing?.index === a.index && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {suggested && <button className="rounded-full bg-accent px-3 py-1.5 text-[13px] font-semibold text-accent-ink" disabled={saving} onClick={() => file(a, suggested.id)}>{suggested.emoji ?? '📁'} {suggested.name}</button>}
                      {projects.filter((p) => p.id !== suggested?.id).slice(0, 12).map((p) => <button key={p.id} className="rounded-full bg-bg-3 px-3 py-1.5 text-[13px]" disabled={saving} onClick={() => file(a, p.id)}>{p.emoji ?? '📁'} {p.name}</button>)}
                      <button className="rounded-full bg-bg-3 px-3 py-1.5 text-[13px]" disabled={saving} onClick={() => file(a)}>Dans les notes, sans projet</button>
                      {saving && <span className="px-1 py-1.5 text-[13px] text-ink-3">Je range…</span>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {error && <p className="px-1 text-[13px] text-imp">{error}</p>}

          {folders ? (
            <div className="space-y-1.5">
              <p className="px-1 text-[13px] text-ink-3">Ranger dans :</p>
              {folders.length === 0 && <p className="px-1 text-[13px] text-ink-3">Aucun dossier dans cette boîte.</p>}
              <div className="flex flex-wrap gap-1.5">
                {folders.map((f) => <button key={f.name} className="rounded-full bg-bg-3 px-3 py-1.5 text-[13.5px]" onClick={() => act('move', f.name)}>{f.label}</button>)}
              </div>
              <Button variant="ghost" className="w-full" onClick={() => setFolders(null)}>Annuler</Button>
            </div>
          ) : (
            <>
              {msg.state !== 'sent' && <Button variant="primary" className="w-full" onClick={() => act('analyse')}>Analyser avec Jarvis</Button>}
              {/* V0.33 : reporter, le message revient tout seul à cette date */}
              {['new', 'kept', 'sent'].includes(msg.state) && (later ? (
                <div className="flex flex-wrap gap-1.5">
                  {snoozeChoices().map((c) => <button key={c.label} className="rounded-full bg-bg-3 px-3 py-1.5 text-[13.5px]" onClick={() => act('snooze', c.until)}>{c.label}</button>)}
                  <button className="px-2 text-[13px] text-ink-3" onClick={() => setLater(false)}>Annuler</button>
                </div>
              ) : <Button className="w-full" onClick={() => setLater(true)}>⏰ Plus tard…</Button>)}
              {inBox && (
                <div className="grid grid-cols-3 gap-1.5 text-[13.5px]">
                  <Button className="!px-1" onClick={() => act('archive')}>Archiver</Button>
                  <Button className="!px-1" onClick={pickFolder}>Dossier…</Button>
                  <Button className="!px-1 !text-imp" onClick={() => act('trash')}>Corbeille</Button>
                </div>
              )}
              <div className="grid grid-cols-2 gap-1.5 text-[13.5px]">
                {!msg.seen && inBox && <Button className="!px-1" onClick={() => act('seen')}>Marquer lu</Button>}
                {/* V0.31.2 : reclasser apprend à Jarvis (gardé comme exemple pour les prochaines analyses) */}
                {msg.state === 'new' && msg.kind === 'jarvis' && <Button className="!px-1" onClick={() => act('toRead')}>Pas important · À lire</Button>}
                {msg.state === 'new' && msg.kind === 'aside' && <Button className="!px-1" onClick={() => act('toInbox')}>Important · À traiter</Button>}
                {msg.state === 'new' && <Button className="!px-1" onClick={() => act('keep')}>Garder dans À faire</Button>}
                {msg.state !== 'new' && <Button className="!px-1" onClick={() => act('restore')}>Remettre à traiter</Button>}
                {inBox && <Button className="!px-1 !text-imp" onClick={() => act('spam')}>Indésirable</Button>}
              </div>
              {msg.unsub && (msg.oneClick && onUnsubscribe
                ? <button className="block px-1 text-[13.5px] text-urg" onClick={() => { const m = msg; close(); onUnsubscribe(m) }}>Se désabonner (en un geste, sans page à ouvrir)</button>
                : <a className="block px-1 text-[13.5px] text-urg" href={msg.unsub} target="_blank" rel="noreferrer noopener">Se désabonner ›</a>)}
              <p className="px-1 pt-1 text-[12px] text-ink-3">Règle pour la suite (sans IA, 0 €) : tout ce qui vient de « {msg.sender} » sera…</p>
              <div className="grid grid-cols-3 gap-1.5 text-[12.5px]">
                {(['important', 'aside', 'ignore'] as const).map((k) => <Button key={k} className="!px-1" onClick={() => { const s = msg.sender; close(); onRule(k, s) }}>{RULE_LABEL[k]}</Button>)}
              </div>
            </>
          )}
        </div>
      )}
    </Sheet>
  )
}
