/**
 * V0.34 : fiche d'un expéditeur : ses derniers e-mails, puis une décision pour tous d'un coup
 * (archiver, corbeille, spam, se désabonner) et une règle pour la suite. Pour juger sur pièces.
 */
import { useEffect, useState } from 'react'
import { Sheet } from '../../ui/Sheet'
import { senderMail, senderName, STATE_LABEL, type MailList, type MailMsg, type RuleKind } from '../../domain/mail'
import { RULE_LABEL } from './MailSheet'

const chip = 'flex min-h-[40px] items-center justify-center rounded-xl px-2 text-[13px] font-semibold active:opacity-70'

export function SenderSheet({ sender, onClose, onOpen, onAll, onUnsubscribe, onRule }: {
  sender: string | null
  onClose: () => void
  onOpen: (m: MailMsg) => void
  onAll: (sender: string, action: 'archive' | 'trash' | 'spam', rule?: RuleKind) => void
  onUnsubscribe: (m: MailMsg) => void
  onRule: (kind: RuleKind, pattern: string) => void
}) {
  const [data, setData] = useState<MailList | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!sender) return
    let live = true
    setData(null); setError('')
    senderMail(sender).then((r) => { if (live) setData(r) }).catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'Liste indisponible') })
    return () => { live = false }
  }, [sender])
  const msgs = data?.messages ?? []
  const open = msgs.filter((m) => ['new', 'sent', 'kept', 'snoozed', 'waiting'].includes(m.state)).length
  const unsub = msgs.find((m) => m.unsub)
  const done = (f: () => void) => { f(); onClose() }

  return (
    <Sheet open={!!sender} onClose={onClose} title={msgs[0] ? senderName(msgs[0].from) : sender ?? ''}>
      {sender && (
        <div className="space-y-2.5 pb-2">
          <p className="px-1 text-[13px] text-ink-3">{sender} · {data ? `${msgs.length} e-mail${msgs.length > 1 ? 's' : ''} ces 90 derniers jours, ${open} encore dans ta boîte` : error || 'Chargement…'}</p>
          {data && (
            <>
              <p className="px-1 text-[12.5px] text-ink-3">Pour tous ses e-mails encore dans ta boîte :</p>
              <div className="grid grid-cols-3 gap-1.5">
                <button className={`${chip} bg-bg-3`} onClick={() => done(() => onAll(sender, 'archive'))}>Archiver</button>
                <button className={`${chip} bg-imp/10 text-imp`} onClick={() => done(() => onAll(sender, 'trash', 'aside'))}>Corbeille</button>
                <button className={`${chip} bg-imp/10 text-imp`} onClick={() => done(() => onAll(sender, 'spam', 'ignore'))}>Spam</button>
              </div>
              {unsub && <button className={`${chip} w-full bg-urg/12 text-urg`} onClick={() => done(() => onUnsubscribe(unsub))}>Se désabonner{unsub.oneClick ? ' (en un geste)' : ''}</button>}
              <p className="px-1 pt-1 text-[12.5px] text-ink-3">Corbeille range aussi ses prochains e-mails dans À lire ; Spam les masque et apprend au filtre de ta boîte.</p>
              <div className="card divide-y divide-line">
                {msgs.map((m) => (
                  <button key={m.id} className="block w-full px-3 py-2 text-left" onClick={() => onOpen(m)}>
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 wrap-anywhere text-[14.5px]">{m.subject || '(sans objet)'}</span>
                      <span className="shrink-0 text-[11.5px] text-ink-3">{new Date(m.at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}</span>
                    </span>
                    <span className="line-clamp-2 text-[12.5px] text-ink-3">{m.state === 'new' && m.kind === 'aside' ? 'À lire' : STATE_LABEL[m.state]}{m.snippet ? ` · ${m.snippet}` : ''}</span>
                  </button>
                ))}
              </div>
              <p className="px-1 pt-1 text-[12px] text-ink-3">Règle pour la suite (sans IA, 0 €) :</p>
              <div className="grid grid-cols-3 gap-1.5 text-[12px]">
                {(['important', 'aside', 'ignore'] as const).map((k) => <button key={k} className={`${chip} bg-bg-3 !font-normal`} onClick={() => done(() => onRule(k, sender))}>{RULE_LABEL[k]}</button>)}
              </div>
            </>
          )}
        </div>
      )}
    </Sheet>
  )
}
