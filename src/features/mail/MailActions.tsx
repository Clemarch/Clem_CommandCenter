/**
 * V0.34 : toutes les décisions sur un e-mail, au même endroit : depuis l'aperçu dans la liste (sans l'ouvrir)
 * et depuis le message ouvert. « Tâche… » et « Plus tard… » se déplient sur place.
 * V0.39 : une rangée de gestes courants, chacun avec son icône ; le reste attend derrière « Plus ».
 * V0.39.1 : Spam rejoint la rangée (geste fréquent) ; « Lire » se fait en touchant l'aperçu.
 * V0.47.2 : La Poste relayée : Archiver, Corbeille et Spam ne sont plus grisés, ils agissent dans le Cockpit.
 */
import { useState, type ReactNode } from 'react'
import { isRelayed, snoozeChoices, taskConsigne, waitChoices, type MailAction, type MailMsg } from '../../domain/mail'
import { IconArchive, IconBan, IconBook, IconCheck, IconClock, IconHourglass, IconInbox, IconMore, IconSpark, IconTrash, IconUser } from '../../ui/icons'

const ic = { width: 19, height: 19 }
const pill = 'inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3 text-[13px] font-medium active:opacity-70'

function Big({ icon, label, tone = 'plain', on = false, disabled = false, onClick }: { icon: ReactNode; label: string; tone?: 'plain' | 'accent' | 'danger'; on?: boolean; disabled?: boolean; onClick: () => void }) {
  const look = tone === 'accent' ? 'bg-accent text-accent-ink' : tone === 'danger' ? 'bg-imp/10 text-imp' : on ? 'bg-accent/20 text-accent' : 'bg-bg-3 text-ink-2'
  return (
    <button type="button" disabled={disabled} className={`flex min-h-[52px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11.5px] font-semibold active:opacity-70 disabled:opacity-35 ${look}`} onClick={onClick} aria-expanded={on || undefined}>
      {icon}<span className="max-w-full wrap-anywhere">{label}</span>
    </button>
  )
}

export function MailActions({ msg, onAct, onUnsubscribe, onSender }: {
  msg: MailMsg
  onAct: (action: MailAction, target?: string) => void
  onUnsubscribe?: () => void
  onSender?: () => void
}) {
  const [open, setOpen] = useState<'task' | 'later' | 'wait' | 'more' | null>(null)
  const [hint, setHint] = useState('')
  const inBox = ['new', 'sent', 'kept', 'snoozed', 'waiting'].includes(msg.state)
  const reclass: { action: MailAction; label: string } | null = msg.state === 'new' ? (msg.kind === 'aside' ? { action: 'toInbox', label: 'À traiter' } : { action: 'toRead', label: 'À lire' }) : null
  const toggle = (k: NonNullable<typeof open>) => setOpen(open === k ? null : k)
  const more = open === 'more' || open === 'later' || open === 'wait'
  // V0.46.1 : La Poste relayée par l'iPhone : le tri se fait dans Mail, le Cockpit sert aux tâches, notes, rendez-vous
  const relay = isRelayed(msg)

  return (
    <div className="space-y-1.5" onClick={(e) => e.stopPropagation()}>
      <div className="flex gap-1.5">
        {msg.state !== 'sent' && <Big icon={<IconSpark {...ic} />} label="Analyser" tone="accent" onClick={() => onAct('analyse')} />}
        <Big icon={<IconCheck {...ic} />} label="Tâche…" on={open === 'task'} onClick={() => toggle('task')} />
        {inBox
          ? <Big icon={<IconArchive {...ic} />} label="Archiver" onClick={() => onAct('archive')} />
          : msg.state !== 'new' && <Big icon={<IconInbox {...ic} />} label="À traiter" onClick={() => onAct('restore')} />}
        {inBox && <Big icon={<IconTrash {...ic} />} label="Corbeille" tone="danger" onClick={() => onAct('trash')} />}
        {inBox && <Big icon={<IconBan {...ic} />} label="Spam" tone="danger" onClick={() => onAct('spam')} />}
        <Big icon={<IconMore {...ic} />} label="Plus" on={more} onClick={() => setOpen(more ? null : 'more')} />
      </div>
      {relay && <p className="text-[12px] text-ink-3">Relayé par Mail sur l’iPhone : Archiver, Corbeille et Spam le retirent du Cockpit. Dans Mail, il reste où il est. Pour ignorer tous les e-mails d’un expéditeur : Ménage rapide › Spam.</p>}
      {open === 'task' && (
        <form className="space-y-1.5 rounded-xl bg-bg-2 p-2.5" onSubmit={(e) => { e.preventDefault(); onAct('analyse', taskConsigne(hint)); setOpen(null); setHint('') }}>
          <p className="text-[12.5px] text-ink-3">Jarvis lit l’e-mail et crée la tâche (avec la date limite s’il la trouve). Ajoute une consigne si tu veux préciser : quoi, quand, dans quel projet.</p>
          <input className="field !py-2 text-[15px]" value={hint} onChange={(e) => setHint(e.target.value)} placeholder="Ex. : payer avant le 20, projet Admin" aria-label="Consigne pour la tâche" />
          <button type="submit" className="flex min-h-[40px] w-full items-center justify-center rounded-xl bg-accent text-[13px] font-semibold text-accent-ink active:opacity-70">Créer la tâche</button>
        </form>
      )}
      {more && (
        <div className="space-y-2 rounded-xl bg-bg-2 p-2.5">
          {(inBox || reclass || msg.state !== 'new') && (
            <div>
              <p className="mb-1 text-[11.5px] font-semibold tracking-wide text-ink-3 uppercase">Plus tard</p>
              <div className="flex flex-wrap gap-1.5">
                {inBox && msg.state !== 'snoozed' && <button className={`${pill} ${open === 'later' ? 'bg-accent/20 text-accent' : 'bg-bg-3'}`} onClick={() => toggle('later')}><IconClock width={16} height={16} />Reporter…</button>}
                {inBox && msg.state !== 'waiting' && <button className={`${pill} ${open === 'wait' ? 'bg-accent/20 text-accent' : 'bg-bg-3'}`} onClick={() => toggle('wait')}><IconHourglass width={16} height={16} />Attendre…</button>}
                {reclass && <button className={`${pill} bg-bg-3`} onClick={() => onAct(reclass.action)}><IconBook width={16} height={16} />{reclass.label}</button>}
                {msg.state !== 'new' && inBox && <button className={`${pill} bg-bg-3`} onClick={() => onAct('restore')}><IconInbox width={16} height={16} />À traiter</button>}
              </div>
            </div>
          )}
          {open === 'wait' && (
            <div className="space-y-1.5">
              <p className="text-[12.5px] text-ink-3">Tu attends une réponse : l’e-mail sort de la liste. Dès que l’expéditeur répond, sa réponse arrive À traiter ; sinon il revient à cette date pour relancer.</p>
              <div className="flex flex-wrap gap-1.5">
                {waitChoices().map((c) => <button key={c.label} className="rounded-full bg-accent/12 px-3 py-1.5 text-[13px] text-accent" onClick={() => { setOpen(null); onAct('wait', c.until) }}>{c.label}</button>)}
              </div>
            </div>
          )}
          {open === 'later' && (
            <div className="flex flex-wrap gap-1.5">
              {snoozeChoices().map((c) => <button key={c.label} className="rounded-full bg-accent/12 px-3 py-1.5 text-[13px] text-accent" onClick={() => { setOpen(null); onAct('snooze', c.until) }}>{c.label}</button>)}
            </div>
          )}
          {((msg.unsub && onUnsubscribe) || onSender) && (
            <div>
              <p className="mb-1 text-[11.5px] font-semibold tracking-wide text-ink-3 uppercase">Désabonnement et expéditeur</p>
              <div className="flex flex-wrap gap-1.5">
                {msg.unsub && onUnsubscribe && <button className={`${pill} bg-urg/12 text-urg`} onClick={onUnsubscribe}><IconBan width={16} height={16} />Désabonner</button>}
                {onSender && <button className={`${pill} bg-bg-3`} onClick={onSender}><IconUser width={16} height={16} />Expéditeur</button>}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
