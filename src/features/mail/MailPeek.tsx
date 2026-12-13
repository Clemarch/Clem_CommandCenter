/**
 * Aperçu des e-mails (V0.31) : un accès au centre e-mails depuis l'Inbox, et la carte « Courrier du jour »
 * du tableau de bord (les importants encore à décider, en 3 lignes).
 */
import { useEffect } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { useNav } from '../../app/nav'
import { CAT_LABEL, listMail, senderName, type MailList } from '../../domain/mail'
import { getSyncConfig } from '../../bridge/mailbox'

function useMailTodo(): MailList | undefined {
  const cached = useLiveQuery(async () => (await db.meta.get('mailList:todo'))?.value as MailList | undefined, [])
  useEffect(() => {
    // Rafraîchi à l'ouverture, sans bloquer l'écran ; hors ligne, la dernière liste connue reste affichée
    void getSyncConfig().then((cfg) => (cfg ? listMail('todo') : undefined)).catch(() => {})
  }, [])
  return cached
}

/** Ligne « ✉️ E-mails · 12 à décider » en tête de l'Inbox. */
export function MailPeek() {
  const { push } = useNav()
  const data = useMailTodo()
  if (!data) return null
  const n = data.counts.todo
  return (
    <button onClick={() => push({ kind: 'mail' })} className="card flex w-full items-center gap-3 p-4 text-left active:opacity-70">
      <span aria-hidden className="text-[22px]">✉️</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[16px] font-semibold">E-mails</span>
        <span className="block text-[13px] text-ink-3">{n ? `${n} à décider · ${data.counts.important} important${data.counts.important > 1 ? 's' : ''}` : 'Rien à décider'}</span>
      </span>
      <span className="text-ink-3" aria-hidden>›</span>
    </button>
  )
}

/** Carte « Courrier du jour » : ce qui demande quelque chose, sans ouvrir Mail. */
export function MailOfTheDay() {
  const { push } = useNav()
  const data = useMailTodo()
  if (!data) return null
  const important = data.messages.filter((m) => m.kind === 'jarvis').slice(0, 3)
  const rest = data.counts.todo - important.length
  return (
    <section className="mt-6">
      <button onClick={() => push({ kind: 'mail' })} className="card block w-full p-4 text-left active:opacity-70">
        <span className="flex items-baseline justify-between">
          <span className="text-[16px] font-semibold">Courrier du jour</span>
          <span className="text-[13px] text-ink-3">{data.counts.todo} à décider</span>
        </span>
        {important.length === 0 && <span className="mt-1 block text-[13.5px] text-ink-3">Rien d’important dans tes boîtes.{rest > 0 ? ` ${rest} message${rest > 1 ? 's' : ''} de côté à trier quand tu veux.` : ''}</span>}
        {important.map((m) => (
          <span key={m.id} className="mt-1.5 block">
            <span className="block truncate text-[14.5px]">{m.subject || '(sans objet)'}</span>
            <span className="block truncate text-[12.5px] text-ink-3">{senderName(m.from)} · {CAT_LABEL[m.cat]}{m.state === 'sent' ? ' · Jarvis s’en occupe' : ''}</span>
          </span>
        ))}
      </button>
    </section>
  )
}
