/** Réglages › Jarvis › E-mails : l'état des boîtes et l'accès au centre e-mails (V0.31). */
import { useEffect, useState } from 'react'
import { Button } from '../../ui/primitives'
import { useNav } from '../../app/nav'
import { boxHealth, mailStatus, probeMail, type MailStatus } from '../../domain/mail'
import { MAIL_GUIDE } from '../mail/MailSettings'

export function MailCard() {
  const [st, setSt] = useState<MailStatus | null>(null)
  const [msg, setMsg] = useState('')
  const { push } = useNav()
  const [checking, setChecking] = useState(false)
  useEffect(() => { void mailStatus().then(setSt).catch((e: unknown) => setMsg(e instanceof Error ? e.message : 'Injoignable')) }, [])
  const verify = async () => {
    setChecking(true)
    try { setSt(await probeMail()); setMsg('') } catch (e) { setMsg(e instanceof Error ? e.message : 'Injoignable') } finally { setChecking(false) }
  }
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
          Relève tous les quarts d’heure{when ? `, dernière ${when}` : ''}.
        </p>
      )}
      {st?.configured && (
        <ul className="mt-2 space-y-1.5">
          {(st.boxes ?? []).map((b) => {
            const h = boxHealth(b)
            return (
              <li key={b.key} className="text-[13px]">
                <span className="font-medium">{h.dot} {b.box}</span> <span className={h.tone === 'bad' ? 'text-imp' : 'text-ink-2'}>· {h.label}</span>
                {h.tone !== 'ok' && <span className="block pl-6 text-[12px] text-ink-3">{h.detail}</span>}
              </li>
            )
          })}
        </ul>
      )}
      {st?.configured && <Button variant="ghost" className="mt-1 w-full" disabled={checking} onClick={verify}>{checking ? 'Vérification…' : 'Vérifier les connexions maintenant'}</Button>}
      <Button className="mt-2 w-full" onClick={() => push({ kind: 'mail' })}>{st?.configured ? 'Ouvrir les e-mails' : 'E-mails et règles'}</Button>
      {msg && <p className="mt-1.5 text-[13px] text-ink-2">{msg}</p>}
    </div>
  )
}
