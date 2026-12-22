/**
 * V0.36 : « Répondre » depuis un e-mail ouvert. Jarvis rédige (Haiku, quelques dixièmes de centime),
 * tu retouches, l'app Mail envoie. L'e-mail passe alors « En attente de réponse » pendant 4 jours.
 */
import { useState } from 'react'
import { Button } from '../../ui/primitives'
import { canReply, draftReply, replyMailto, wantsMeeting } from '../../domain/mailReply'
import { waitChoices, type MailMsg } from '../../domain/mail'

export function ReplyBox({ msg, text, onSent }: { msg: MailMsg; text: string; onSent: (until: string) => void }) {
  const [open, setOpen] = useState(false)
  const [hint, setHint] = useState('')
  const [draft, setDraft] = useState<{ text: string; ai: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  if (!canReply(msg)) return null

  const write = async () => {
    setBusy(true)
    try {
      const { aiEndpoint } = await import('../../domain/jarvis/run')
      // V0.49 : l'e-mail parle de se voir : la réponse propose de vrais créneaux libres
      let slots: string[] = []
      if (wantsMeeting(`${msg.subject} ${text} ${hint}`)) {
        const [{ currentDb }, { agendaEvents }, S] = await Promise.all([import('../../domain/actions'), import('../../domain/calendar'), import('../../domain/slots')])
        const now = new Date()
        const tasks = await currentDb().tasks.filter((t) => !t.deletedAt && t.status === 'active').toArray()
        slots = S.proposeSlots(tasks, await agendaEvents(), now, { minutes: 60, count: 4, from: now, to: new Date(now.getTime() + 10 * 86_400_000) }).map(S.slotLine)
      }
      setDraft(await draftReply(await aiEndpoint(), msg, text, hint, undefined, slots))
    } finally { setBusy(false) }
  }
  const href = draft ? replyMailto(msg, draft.text) : null
  // « Dans 4 jours » : assez pour une réponse normale, pas assez pour oublier
  const until = waitChoices()[1].until

  if (!open) return <button className="w-full rounded-xl bg-accent/12 py-2.5 text-[14.5px] font-semibold text-accent" onClick={() => setOpen(true)}>✍️ Répondre avec Jarvis</button>
  return (
    <div className="space-y-2 rounded-xl bg-bg-2 p-3" aria-label="Réponse">
      {!draft ? (
        <>
          <input className="field" placeholder="Ce que tu veux dire (facultatif) : « ok pour mardi »" value={hint} onChange={(e) => setHint(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void write() }} />
          <Button variant="primary" className="w-full" disabled={busy} onClick={() => void write()}>{busy ? 'Jarvis rédige…' : 'Rédiger la réponse'}</Button>
        </>
      ) : (
        <>
          <textarea aria-label="Brouillon de réponse" className="field min-h-[160px] text-[14.5px] leading-snug" value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
          {!draft.ai && <p className="text-[12.5px] text-ink-3">IA indisponible : une trame à compléter.</p>}
          {/\[à compléter\]/.test(draft.text) && <p className="text-[12.5px] text-imp">Complète les « [à compléter] » avant d’envoyer.</p>}
          <div className="flex gap-2">
            {href && <a className="flex-1 rounded-xl bg-accent py-2.5 text-center text-[14.5px] font-semibold text-accent-ink" href={href} onClick={() => setTimeout(() => onSent(until), 400)}>Ouvrir dans Mail</a>}
            <Button className="shrink-0" onClick={() => void navigator.clipboard?.writeText(draft.text)}>Copier</Button>
            <Button className="shrink-0" disabled={busy} onClick={() => { setDraft(null) }}>Refaire</Button>
          </div>
          <p className="text-[12px] text-ink-3">Envoyé depuis Mail, l’e-mail passe « En attente de réponse » : il revient dans 4 jours si personne ne répond.</p>
        </>
      )}
    </div>
  )
}
