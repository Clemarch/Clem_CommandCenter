import { useState } from 'react'
import { differenceInCalendarDays } from 'date-fns'
import { db } from '../../db/schema'
import { useWatched } from '../../lib/useWatched'
import { addressesAhead, addressLine, mapsLink, type PlaceStay } from '../../domain/jarvis/addresses'
import { Sheet } from '../../ui/Sheet'

const when = (s: PlaceStay, now: Date) => {
  const d = differenceInCalendarDays(new Date(`${s.day}T12:00`), now)
  return s.here ? `À ${s.place}` : `Tu arrives à ${s.place}${d <= 0 ? ' aujourd’hui' : d === 1 ? ' demain' : ' après-demain'}`
}

/** V0.78 : les adresses gardées là où tu es, ou là où tu arrives. Lisibles sans réseau. */
export function AddressesCard({ now }: { now: Date }) {
  const stays = useWatched(() => Promise.all([db.lists.toArray(), db.listItems.toArray(), db.meta.bulkGet(['trips', 'calendar'])]), () => addressesAhead(now), [now.toDateString()], [] as PlaceStay[])
  const [place, setPlace] = useState<string | null>(null)
  if (!stays.length) return null
  const open = stays.find((s) => s.place === place)
  return (
    <>
    <section aria-label="Adresses gardées" className="card mt-3 divide-y divide-line px-4">
      {stays.map((s) => (
        <button key={s.place} className="block w-full py-3 text-left active:opacity-70" onClick={() => setPlace(s.place)}>
          <span className="block text-[16px] leading-snug font-semibold">{when(s, now)}</span>
          <span className="block text-[14px] text-ink-2">{addressLine(s)} ›</span>
        </button>
      ))}
    </section>
      <Sheet open={!!open} onClose={() => setPlace(null)} title={open ? `Tes adresses à ${open.place}` : ''}>
        {open && (
          <ul className="divide-y divide-line pb-2">
            {open.items.map((i) => (
              <li key={i.id} className="py-3 text-[14.5px] leading-snug">
                <a href={mapsLink(i, open.place)} target="_blank" rel="noreferrer" className="text-[16px] font-semibold text-accent">{i.text}</a>
                {i.near && <span className="ml-2 text-[13px] text-[color:var(--c-lv1)]">près de ton hôtel</span>}
                {i.address && <p>{i.address}</p>}
                {(i.hours || i.price) && <p className="text-ink-2">{[i.hours, i.price].filter(Boolean).join(' · ')}</p>}
                {i.summary && <p className="text-ink-2">{i.summary}</p>}
                <p className="text-[13px] text-ink-3">{i.list}</p>
              </li>
            ))}
          </ul>
        )}
      </Sheet>
    </>
  )
}
