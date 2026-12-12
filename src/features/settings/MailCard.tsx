/** Réglages › Jarvis › E-mails (V0.27) : la boîte aux lettres relève ta messagerie (IMAP) et Jarvis trie chaque message. */
import { useEffect, useState } from 'react'
import { Button } from '../../ui/primitives'
import { useNav } from '../../app/nav'
import { getSyncConfig, syncNow } from '../../bridge/mailbox'
import { AI_GUIDE } from './AiSection'

interface MailStatus { configured: boolean; at?: string; read?: number; kept?: number; aside?: number; boxes?: unknown[]; error?: string }

async function call(path: string, method = 'GET'): Promise<MailStatus | null> {
  const cfg = await getSyncConfig()
  if (!cfg) return null
  const res = await fetch(`${cfg.url}${path}`, { method, cache: 'no-store', headers: { Authorization: `Bearer ${cfg.token}` } })
  if (!res.ok) throw new Error(res.status === 404 ? 'Boîte aux lettres pas encore à jour' : `Erreur ${res.status}`)
  return (await res.json()) as MailStatus
}

export function MailCard() {
  const [st, setSt] = useState<MailStatus | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const { push } = useNav()
  useEffect(() => { void call('/mail/status').then(setSt).catch((e: unknown) => setMsg(e instanceof Error ? e.message : 'Injoignable')) }, [])
  const check = async () => {
    setBusy(true); setMsg('')
    try {
      const r = await call('/mail/check', 'POST')
      if (r?.error) setMsg(`Relève impossible : ${r.error}`)
      else if (r) { setMsg(`${r.read ?? 0} nouveau${(r.read ?? 0) > 1 ? 'x' : ''} message${(r.read ?? 0) > 1 ? 's' : ''}, ${r.kept ?? 0} à traiter par Jarvis`); await syncNow() }
      setSt(await call('/mail/status'))
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Échec') } finally { setBusy(false) }
  }
  const when = st?.at ? new Date(st.at).toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : ''
  return (
    <div>
      <div className="text-[14px] font-semibold">E-mails</div>
      {!st?.configured ? (
        <p className="mt-0.5 text-[12.5px] text-ink-3">
          La boîte aux lettres peut relever ta messagerie tous les quarts d’heure (lecture seule, rien n’est marqué lu) : Jarvis comprend chaque message utile (colis, billets, rendez-vous, factures…) et crée la tâche ou l’événement qui va avec. Les pubs sont écartées sans IA. <a className="text-accent" href={`${AI_GUIDE.split('#')[0]}#e-mails`} target="_blank" rel="noreferrer">Activer (2 secrets par boîte)</a>
        </p>
      ) : (
        <p className="mt-0.5 text-[12.5px] text-ink-3">
          Relève tous les quarts d’heure{when ? `, dernière ${when}` : ''} : {st.read ?? 0} message{(st.read ?? 0) > 1 ? 's' : ''} lus, {st.kept ?? 0} gardé{(st.kept ?? 0) > 1 ? 's' : ''} pour Jarvis, {st.aside ?? 0} mis de côté sans IA.
          {st.error && <span className="block text-imp">Dernière erreur : {st.error}</span>}
        </p>
      )}
      {!st?.configured && <Button className="mt-2 w-full" onClick={() => push({ kind: 'mail' })}>Règles de tri</Button>}
      {st?.configured && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Button disabled={busy} onClick={check}>{busy ? 'Relève…' : 'Relever maintenant'}</Button>
          <Button onClick={() => push({ kind: 'mail' })}>Règles de tri</Button>
        </div>
      )}
      {msg && <p className="mt-1.5 text-[13px] text-ink-2">{msg}</p>}
    </div>
  )
}
