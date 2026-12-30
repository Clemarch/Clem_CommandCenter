import { useState } from 'react'
import { db } from '../../db/schema'
import { useWatched } from '../../lib/useWatched'
import { applyGroup, prepareTidy, TIDY_MIN, tidyInbox, untouched, type Tidy, type TidyGroup } from '../../domain/jarvis/tidyInbox'
import { Button } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { useToast } from '../../ui/Toast'

const watch = () => Promise.all([db.inbox.where('status').equals('new').toArray(), db.listItems.toArray(), db.lists.toArray()])

/** V0.78 : l'Inbox en quelques décisions, un groupe à la fois. */
export function TidyCard() {
  const tidy = useWatched(watch, () => tidyInbox(), [], null as Tidy | null)
  const waiting = useWatched(watch, async () => (await untouched()).length, [], 0)
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  const toast = useToast()
  const n = tidy?.groups.reduce((s, g) => s + g.rows.length, 0) ?? 0
  if (!tidy || (!open && n < TIDY_MIN && n + waiting < TIDY_MIN)) return null
  const ask = async () => {
    setAsking(true)
    try { const k = await prepareTidy(); if (!k) toast.show('Jarvis n’a rien pu proposer de plus', { tone: 'warn' }) } finally { setAsking(false) }
  }
  return (
    <>
    <section aria-label="Vider l’Inbox" className="card p-4">
      <p className="text-[17px] leading-snug font-semibold">{n >= TIDY_MIN ? `${n} éléments, ${tidy.groups.length} décision${tidy.groups.length > 1 ? 's' : ''}` : `${waiting} éléments sans proposition`}</p>
      <div className="mt-3 flex gap-2">
        {waiting > 0 && <Button className="flex-1" disabled={asking} onClick={() => void ask()}>{asking ? 'Jarvis regarde…' : n >= TIDY_MIN ? `Regarder les ${waiting} autres` : 'Demander à Jarvis'}</Button>}
        {n >= TIDY_MIN && <Button variant="primary" className="flex-1" onClick={() => setOpen(true)}>Vider l’Inbox</Button>}
      </div>
    </section>
      <Sheet open={open} onClose={() => setOpen(false)} title="Vider l’Inbox">
        {tidy.groups.map((g) => <Group key={g.key} g={g} />)}
        {!tidy.groups.length && <p className="py-3 text-[15px]">C’est fait.</p>}
        {tidy.rest > 0 && <p className="mt-3 pb-2 text-[14px] text-ink-2">{tidy.rest} élément{tidy.rest > 1 ? 's restent' : ' reste'} à regarder un par un : un doute, un choix à faire, ou rien de proposé.</p>}
      </Sheet>
    </>
  )
}

function Group({ g }: { g: TidyGroup }) {
  const toast = useToast()
  const [off, setOff] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const ids = g.rows.map((r) => r.id).filter((id) => !off.includes(id))
  const go = async () => {
    setBusy(true)
    try { const r = await applyGroup(g.key, ids); toast.show(r.message, { undo: r.undo, tone: r.ok ? 'ok' : 'warn' }) } finally { setBusy(false) }
  }
  return (
    <section aria-label={g.title} className="mb-5">
      <h3 className="text-[17px] font-semibold">{g.title}</h3>
      <ul className="mt-1 divide-y divide-line">
        {g.rows.map((r) => (
          <li key={r.id}>
            <label className="flex items-start gap-3 py-2.5">
              <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--c-accent)]" checked={!off.includes(r.id)} onChange={() => setOff((o) => (o.includes(r.id) ? o.filter((x) => x !== r.id) : [...o, r.id]))} />
              <span className="min-w-0 flex-1 text-[15px] leading-snug [overflow-wrap:anywhere]">{r.label}<span className="block text-[13.5px] text-ink-3 first-letter:uppercase">{r.detail}</span></span>
            </label>
          </li>
        ))}
      </ul>
      <Button variant={g.key === 'drop' ? 'soft' : 'primary'} className="mt-2 w-full" disabled={busy || !ids.length} onClick={() => void go()}>{g.verb}{ids.length > 1 ? ` les ${ids.length}` : ''}</Button>
    </section>
  )
}
