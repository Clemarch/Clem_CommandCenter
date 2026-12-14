/**
 * V0.34 : toutes les décisions sur un e-mail, au même endroit : depuis l'aperçu dans la liste (sans l'ouvrir)
 * et depuis le message ouvert. Une ligne, un geste ; « Tâche… » et « Plus tard… » se déplient sur place.
 */
import { useState } from 'react'
import { snoozeChoices, taskConsigne, waitChoices, type MailAction, type MailMsg } from '../../domain/mail'

const chip = 'flex min-h-[40px] items-center justify-center rounded-xl px-2 text-[13px] font-semibold active:opacity-70'

export function MailActions({ msg, onAct, onUnsubscribe, onSender, onRead }: {
  msg: MailMsg
  onAct: (action: MailAction, target?: string) => void
  onUnsubscribe?: () => void
  onSender?: () => void
  /** Dans la liste : ouvrir le message en entier */
  onRead?: () => void
}) {
  const [open, setOpen] = useState<'task' | 'later' | 'wait' | null>(null)
  const [hint, setHint] = useState('')
  const inBox = ['new', 'sent', 'kept', 'snoozed', 'waiting'].includes(msg.state)
  const reclass: { action: MailAction; label: string } | null = msg.state === 'new' ? (msg.kind === 'aside' ? { action: 'toInbox', label: 'À traiter' } : { action: 'toRead', label: 'À lire' }) : null

  return (
    <div className="space-y-1.5" onClick={(e) => e.stopPropagation()}>
      <div className="grid grid-cols-4 gap-1.5">
        {onRead && <button className={`${chip} bg-bg-3`} onClick={onRead}>Lire</button>}
        {msg.state !== 'sent' && <button className={`${chip} bg-accent text-accent-ink`} onClick={() => onAct('analyse')}>Jarvis</button>}
        <button className={`${chip} ${open === 'task' ? 'bg-accent/20 text-accent' : 'bg-accent/12 text-accent'}`} onClick={() => setOpen(open === 'task' ? null : 'task')}>Tâche…</button>
        {inBox && <button className={`${chip} bg-bg-3`} onClick={() => onAct('archive')}>Archiver</button>}
        {reclass && <button className={`${chip} bg-bg-3`} onClick={() => onAct(reclass.action)}>{reclass.label}</button>}
        {inBox && msg.state !== 'snoozed' && <button className={`${chip} ${open === 'later' ? 'bg-accent/20 text-accent' : 'bg-bg-3'}`} onClick={() => setOpen(open === 'later' ? null : 'later')}>Reporter…</button>}
        {inBox && msg.state !== 'waiting' && <button className={`${chip} ${open === 'wait' ? 'bg-accent/20 text-accent' : 'bg-bg-3'}`} onClick={() => setOpen(open === 'wait' ? null : 'wait')}>Attendre…</button>}
        {msg.state !== 'new' && <button className={`${chip} bg-bg-3`} onClick={() => onAct('restore')}>À traiter</button>}
        {inBox && <button className={`${chip} bg-imp/10 text-imp`} onClick={() => onAct('trash')}>Corbeille</button>}
        {inBox && <button className={`${chip} bg-imp/10 text-imp`} onClick={() => onAct('spam')}>Spam</button>}
        {msg.unsub && onUnsubscribe && <button className={`${chip} bg-urg/12 text-urg`} onClick={onUnsubscribe}>Désabonner</button>}
        {onSender && <button className={`${chip} bg-bg-3`} onClick={onSender}>Expéditeur</button>}
      </div>
      {open === 'task' && (
        <form className="space-y-1.5 rounded-xl bg-bg-2 p-2.5" onSubmit={(e) => { e.preventDefault(); onAct('analyse', taskConsigne(hint)); setOpen(null); setHint('') }}>
          <p className="text-[12.5px] text-ink-3">Jarvis lit l’e-mail et crée la tâche (avec la date limite s’il la trouve). Ajoute une consigne si tu veux préciser : quoi, quand, dans quel projet.</p>
          <input className="field !py-2 text-[15px]" value={hint} onChange={(e) => setHint(e.target.value)} placeholder="Ex. : payer avant le 20, projet Admin" aria-label="Consigne pour la tâche" />
          <button type="submit" className={`${chip} w-full bg-accent text-accent-ink`}>Créer la tâche</button>
        </form>
      )}
      {open === 'wait' && (
        <div className="space-y-1.5 rounded-xl bg-bg-2 p-2">
          <p className="px-1 text-[12.5px] text-ink-3">Tu attends une réponse : l’e-mail sort de la liste. Dès que l’expéditeur répond, sa réponse arrive À traiter ; sinon il revient à cette date pour relancer.</p>
          <div className="flex flex-wrap gap-1.5">
            {waitChoices().map((c) => <button key={c.label} className="rounded-full bg-bg-3 px-3 py-1.5 text-[13px]" onClick={() => { setOpen(null); onAct('wait', c.until) }}>{c.label}</button>)}
          </div>
        </div>
      )}
      {open === 'later' && (
        <div className="flex flex-wrap gap-1.5 rounded-xl bg-bg-2 p-2">
          {snoozeChoices().map((c) => <button key={c.label} className="rounded-full bg-bg-3 px-3 py-1.5 text-[13px]" onClick={() => { setOpen(null); onAct('snooze', c.until) }}>{c.label}</button>)}
        </div>
      )}
    </div>
  )
}
