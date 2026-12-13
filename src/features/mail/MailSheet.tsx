/** Un e-mail ouvert (V0.31) : le lire en entier, puis décider (Jarvis, archive, corbeille, dossier, règle). */
import { useState } from 'react'
import { Button } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { CAT_LABEL, STATE_LABEL, mailFolders, readMail, senderName, type MailAction, type MailFolder, type MailMsg, type RuleKind } from '../../domain/mail'

export const RULE_LABEL: Record<RuleKind, string> = { important: 'Toujours pour Jarvis', aside: 'Toujours de côté', ignore: 'Ignorer' }

export function MailSheet({ msg, onClose, onAct, onRule }: {
  msg: MailMsg | null
  onClose: () => void
  onAct: (ids: string[], action: MailAction, folder?: string) => void
  onRule: (kind: RuleKind, pattern: string) => void
}) {
  const [text, setText] = useState<{ id: string; text: string } | null>(null)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const [folders, setFolders] = useState<MailFolder[] | null>(null)
  const close = () => { setText(null); setFolders(null); setError(''); onClose() }
  const act = (action: MailAction, folder?: string) => { if (!msg) return; const id = msg.id; close(); onAct([id], action, folder) }
  const read = async () => {
    if (!msg) return
    setReading(true); setError('')
    try { const r = await readMail(msg.id); setText({ id: msg.id, text: r.text }) } catch (e) { setError(e instanceof Error ? e.message : 'Lecture impossible') } finally { setReading(false) }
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
          </div>
          {text?.id === msg.id ? (
            <div className="max-h-[45vh] overflow-y-auto rounded-xl bg-bg-2 p-3 text-[14px] whitespace-pre-wrap text-ink-2">{text.text || '(message vide)'}</div>
          ) : (
            <>
              {msg.snippet && <p className="px-1 text-[14px] text-ink-2">{msg.snippet}{msg.snippet.length >= 299 ? '…' : ''}</p>}
              <Button className="w-full" disabled={reading} onClick={read}>{reading ? 'Lecture…' : 'Lire le message'}</Button>
            </>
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
              {inBox && (
                <div className="grid grid-cols-3 gap-1.5 text-[13.5px]">
                  <Button className="!px-1" onClick={() => act('archive')}>Archiver</Button>
                  <Button className="!px-1" onClick={pickFolder}>Ranger…</Button>
                  <Button className="!px-1 !text-imp" onClick={() => act('trash')}>Corbeille</Button>
                </div>
              )}
              <div className="grid grid-cols-2 gap-1.5 text-[13.5px]">
                {!msg.seen && inBox && <Button className="!px-1" onClick={() => act('seen')}>Marquer lu</Button>}
                {msg.state === 'new' || msg.state === 'sent' ? <Button className="!px-1" onClick={() => act('keep')}>Rien à faire</Button> : <Button className="!px-1" onClick={() => act('restore')}>Remettre à décider</Button>}
              </div>
              {msg.unsub && <a className="block px-1 text-[13.5px] text-urg" href={msg.unsub} target="_blank" rel="noreferrer noopener">Se désabonner ›</a>}
              <p className="px-1 pt-1 text-[12px] text-ink-3">Pour la suite, tout ce qui vient de « {msg.sender} » :</p>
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
