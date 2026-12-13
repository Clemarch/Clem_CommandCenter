/** Réglages › Jarvis › E-mails : l'état des boîtes et l'accès au centre e-mails (V0.31). */
import { useEffect, useState } from 'react'
import { Button } from '../../ui/primitives'
import { useNav } from '../../app/nav'
import { mailStatus, type MailStatus } from '../../domain/mail'
import { MAIL_GUIDE } from '../mail/MailSettings'

export function MailCard() {
  const [st, setSt] = useState<MailStatus | null>(null)
  const [msg, setMsg] = useState('')
  const { push } = useNav()
  useEffect(() => { void mailStatus().then(setSt).catch((e: unknown) => setMsg(e instanceof Error ? e.message : 'Injoignable')) }, [])
  const when = st?.at ? new Date(st.at).toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : ''
  return (
    <div>
      <div className="text-[14px] font-semibold">E-mails</div>
      {!st?.configured ? (
        <p className="mt-0.5 text-[12.5px] text-ink-3">
          La boîte aux lettres relève tes boîtes tous les quarts d’heure. Tu vois chaque message dans le Cockpit et tu décides : Jarvis (tâche, événement, note), archive, corbeille, dossier. <a className="text-accent" href={MAIL_GUIDE} target="_blank" rel="noreferrer">Connecter une boîte (guide)</a>
        </p>
      ) : (
        <p className="mt-0.5 text-[12.5px] text-ink-3">
          {(st.boxes ?? []).map((b) => b.box).join(', ')} · relève tous les quarts d’heure{when ? `, dernière ${when}` : ''}.
          {st.error && <span className="block text-imp">Dernière erreur : {st.error}</span>}
        </p>
      )}
      <Button className="mt-2 w-full" onClick={() => push({ kind: 'mail' })}>{st?.configured ? 'Ouvrir les e-mails' : 'E-mails et règles'}</Button>
      {msg && <p className="mt-1.5 text-[13px] text-ink-2">{msg}</p>}
    </div>
  )
}
