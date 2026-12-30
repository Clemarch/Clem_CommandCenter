/**
 * V0.65 : tes billets travaillent pour toi. Sur l'accueil, le billet à montrer dans les deux heures ; et quand un billet
 * ne dit pas la même heure que le programme du voyage, la suite de la journée à décaler en un geste.
 */
import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { useNav } from '../../app/nav'
import { listDocs } from '../../domain/docs'
import { isTransport } from '../../domain/program'
import { applyShift, clockOf, dismissShift, findShifts, hiddenTickets, hideTicket, ticketKey, ticketsNow, type Shift, type TicketNow } from '../../domain/tickets'
import { PdfViewer } from '../../ui/PdfViewer'
import { Button } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'

const hm = (d: Date) => format(d, "H'h'mm").replace(/h00$/, 'h')
const hours = (n: number) => (n < 60 ? `${n} min` : `${Math.floor(n / 60)}h${n % 60 ? String(n % 60).padStart(2, '0') : ''}`)
const when = (t: TicketNow) => (t.in > 0 ? `Dans ${hours(t.in)}` : t.in > -5 ? 'Maintenant' : 'En cours')

export function HomeTickets({ now }: { now: Date }) {
  const docs = useLiveQuery(() => listDocs(new Date()), [now.toDateString()])
  const hidden = useLiveQuery(hiddenTickets, [])
  const [reading, setReading] = useState<TicketNow['doc'] | null>(null)
  const near = docs && hidden ? ticketsNow(docs, now).filter((t) => !hidden.has(ticketKey(t))).slice(0, 2) : []
  return (
    <>
      {near.map((t) => <TicketCard key={ticketKey(t)} t={t} onOpen={() => setReading(t.doc)} />)}
      <ShiftCards now={now} />
      {reading && <PdfViewer attachmentId={reading.id} title={reading.title} onClose={() => setReading(null)} />}
    </>
  )
}

function TicketCard({ t, onOpen }: { t: TicketNow; onOpen: () => void }) {
  const { push } = useNav()
  const toast = useToast()
  const stay = t.doc.type === 'booking'
  return (
    <section className="card mt-5 p-4" aria-label={stay ? 'Ta réservation' : 'Ton billet'}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="kicker !text-[12px]">{stay ? 'TA RÉSERVATION' : 'TON BILLET'}</span>
        <span className="num text-[14px] font-semibold text-accent">{when(t)}</span>
      </div>
      <button className="mt-1 block w-full text-left text-[19px] leading-tight font-semibold" onClick={() => push({ kind: 'doc', id: t.doc.id })}>{t.doc.title}</button>
      <p className="num mt-1 text-[14px] text-ink-2">{hm(t.start)}{t.end ? ` à ${hm(t.end)}` : ''}{t.doc.ref ? <> · réf. <span className="select-all">{t.doc.ref}</span></> : ''}</p>
      <div className="mt-3 flex gap-2">
        <Button variant="primary" className="flex-1" onClick={onOpen}>{stay ? 'Voir la réservation' : 'Voir le billet'}</Button>
        <Button onClick={async () => toast.show(stay ? 'Réservation masquée pour cette fois' : 'Billet masqué pour ce départ', { undo: await hideTicket(t) })}>Masquer</Button>
      </div>
    </section>
  )
}

/** La journée à décaler : la plus proche sur l'accueil, celle du document ou du voyage sur sa fiche. */
export function ShiftCards({ now, docId, tripKey }: { now: Date; docId?: string; tripKey?: string }) {
  const all = useLiveQuery(async () => findShifts(await listDocs(new Date())), [now.toDateString(), now.getHours()], [])
  const mine = docId ? all.filter((s) => s.doc?.id === docId) : tripKey ? all.filter((s) => s.tripKey === tripKey) : all
  return mine[0] ? <ShiftCard key={mine[0].key} s={mine[0]} /> : null
}

function ShiftCard({ s }: { s: Shift }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const day = format(new Date(`${s.day}T12:00`), 'EEEE d MMMM', { locale: fr })
  const what = isTransport(s.ride.title) ? 'Ton billet' : 'Ta réservation'
  const same = s.ride.from === s.ride.to
  const apply = async () => {
    setBusy(true)
    try {
      const r = await applyShift(s)
      toast.show(r.message, r.ok ? { undo: r.undo } : undefined)
    } finally { setBusy(false) }
  }
  return (
    <section className="card mt-5 p-4" aria-label="Journée à décaler">
      <div className="kicker !text-[12px]">{day.toUpperCase()}</div>
      <h2 className="mt-1 text-[17px] leading-snug font-semibold">
        {s.doc
          ? same ? `${what} finit à ${clockOf(s.ride.end)}` : `${what} dit ${clockOf(s.ride.to)}, ton programme ${clockOf(s.ride.from)}`
          : same ? `« ${s.ride.title} » arrive à ${clockOf(s.ride.end)}` : `« ${s.ride.title} » passe de ${clockOf(s.ride.from)} à ${clockOf(s.ride.to)}`}
      </h2>
      {s.doc && <p className="mt-0.5 text-[13.5px] text-ink-3">{s.ride.title}</p>}
      {s.rows.length > 0 && (
        <ul className="mt-2.5 space-y-1.5" aria-label="Nouveaux horaires">
          {s.rows.map((x) => (
            <li key={x.id} className="flex gap-3 text-[14.5px]">
              <span className="num w-28 shrink-0"><s className="text-ink-3">{clockOf(x.from)}</s> <b>{clockOf(x.to)}</b></span>
              <span className="min-w-0 flex-1">{x.title}</span>
            </li>
          ))}
        </ul>
      )}
      {s.stuck.length > 0 && <ul className="mt-2.5 space-y-1 text-[14px] text-late" aria-label="À revoir toi-même">{s.stuck.map((x) => <li key={x}>{x}</li>)}</ul>}
      {s.rows.length > 0 && <p className="mt-2 text-[12.5px] text-ink-3">Vérifie les horaires d’ouverture. Les réservations ne bougent pas.</p>}
      <div className="mt-3 flex gap-2">
        {(s.rows.length > 0 || !same) && <Button variant="primary" className="flex-1" disabled={busy} onClick={() => void apply()}>{s.rows.length ? 'Décaler la journée' : 'Corriger l’heure'}</Button>}
        <Button disabled={busy} onClick={async () => toast.show('Programme laissé tel quel', { undo: await dismissShift(s.key) })}>{s.rows.length || !same ? 'Laisser' : 'J’ai vu'}</Button>
      </div>
    </section>
  )
}
