/**
 * Réglages › Mon contexte (V0.44) : le petit fichier texte sur ta vie, relu tout seul.
 * Dates → échéances de vie et anniversaires (rappel + Calendrier) ; chaque semaine, Haiku y cherche ce qu'il ne faut pas oublier.
 */
import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import { Button } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'
import { LIFE_MAX, LIFE_TEMPLATE, parseLifeDates, actionFor, daysUntil } from '../../domain/life/context'
import { getLife, setLife } from '../../domain/life/store'
import type { WatchPoint } from '../../domain/life/daily'

export function LifeCard() {
  const toast = useToast()
  const [text, setText] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  useEffect(() => { void getLife().then((t) => setText(t)) }, [])
  const conf = useLiveQuery(async () => {
    const rows = await db.meta.bulkGet(['lifeCalendar', 'weatherOn', 'lifeForAi', 'lifeWatch', 'lifeUpdatedAt'])
    return { calendar: rows[0]?.value !== false, weather: rows[1]?.value !== false, ai: rows[2]?.value !== false, watch: rows[3]?.value as { at: string; points: WatchPoint[] } | undefined, updated: rows[4]?.value as string | undefined }
  }, [], { calendar: true, weather: true, ai: true, watch: undefined as { at: string; points: WatchPoint[] } | undefined, updated: undefined as string | undefined })

  const value = text ?? ''
  const dates = parseLifeDates(value).slice(0, 6)
  const save = async () => {
    await setLife(value)
    setDirty(false)
    setBusy(true)
    try {
      const { runLifeDaily } = await import('../../domain/life/daily')
      const r = await runLifeDaily()
      toast.show(r ? r.message : 'Enregistré : rien de nouveau à rappeler')
    } finally { setBusy(false) }
  }
  const reread = async () => {
    setBusy(true)
    try {
      await db.meta.bulkPut([{ key: 'lifeDailyDay', value: null }, { key: 'lifeWatch', value: null }, { key: 'weatherAlerts', value: null }])
      const { runLifeDaily } = await import('../../domain/life/daily')
      const r = await runLifeDaily()
      toast.show(r ? r.message : 'Relu : rien de nouveau')
    } finally { setBusy(false) }
  }
  const exportTxt = async () => {
    const file = new File([value], 'mon-contexte.txt', { type: 'text/plain' })
    const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean }
    if (nav.share && nav.canShare?.({ files: [file] })) { await nav.share({ files: [file] }).catch(() => {}); return }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(file)
    a.download = file.name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  }
  const importTxt = async (f?: File) => {
    if (!f) return
    const t = (await f.text()).slice(0, LIFE_MAX)
    setText(t)
    setDirty(true)
    if (fileRef.current) fileRef.current.value = ''
  }

  return (
    <div className="card space-y-3 p-4">
      <div>
        <div className="text-[14px] font-semibold">Mon contexte</div>
        <p className="mt-0.5 text-[12.5px] text-ink-3">Un petit fichier texte sur ta vie : proches, anniversaires, papiers, logement, santé. Il reste sur l’iPhone. Le Cockpit le relit chaque jour (les dates deviennent des rappels et des événements), Jarvis chaque semaine (ce qu’il ne faut pas oublier).</p>
      </div>
      <textarea
        aria-label="Mon contexte"
        className="field min-h-[220px] font-mono text-[13px] leading-snug"
        value={value}
        placeholder="Touche « Modèle » pour partir d’une trame."
        maxLength={LIFE_MAX}
        onChange={(e) => { setText(e.target.value); setDirty(true) }}
      />
      <div className="grid grid-cols-2 gap-2">
        <Button variant="primary" disabled={!dirty || busy} onClick={() => void save()}>{busy ? '…' : 'Enregistrer'}</Button>
        <Button disabled={busy || !value.trim()} onClick={() => void reread()}>Relire maintenant</Button>
        {!value.trim() && <Button onClick={() => { setText(LIFE_TEMPLATE); setDirty(true) }}>Modèle</Button>}
        <Button variant="ghost" disabled={!value.trim()} onClick={() => void exportTxt()}>Exporter (.txt)</Button>
        <Button variant="ghost" onClick={() => fileRef.current?.click()}>Importer (.txt)</Button>
      </div>
      <input ref={fileRef} type="file" accept="text/plain,.txt,.md,application/json,.json" hidden onChange={(e) => void importTxt(e.target.files?.[0])} />
      {dates.length > 0 && (
        <div>
          <div className="text-[13px] text-ink-2">Dates repérées</div>
          <ul className="mt-1 space-y-0.5 text-[13px] text-ink-3">
            {dates.map((d) => (
              <li key={d.key}><span className="num">{format(d.on, 'd MMM', { locale: fr })}</span> · {d.kind === 'birthday' ? '🎂' : d.kind === 'feast' ? '🎉' : '📌'} {d.label} · rappel <span className="num">{d.leadDays} j</span> avant{daysUntil(d) <= d.leadDays ? ` (« ${actionFor(d)} »)` : ''}</li>
            ))}
          </ul>
        </div>
      )}
      {conf.watch?.points?.length ? (
        <div>
          <div className="text-[13px] text-ink-2">Relu par Jarvis le {format(new Date(conf.watch.at), 'd MMM', { locale: fr })}</div>
          <ul className="mt-1 space-y-0.5 text-[13px] text-ink-3">{conf.watch.points.map((p) => <li key={p.text}>– {p.text}</li>)}</ul>
        </div>
      ) : null}
      <div className="space-y-2 border-t border-line pt-3">
        {([['lifeCalendar', 'Anniversaires et échéances au Calendrier', conf.calendar], ['weatherOn', 'Météo sur mes sorties en extérieur', conf.weather], ['lifeForAi', 'Jarvis peut lire ma fiche', conf.ai]] as const).map(([k, l, v]) => (
          <label key={k} className="flex items-center justify-between gap-3">
            <span className="text-[14px] text-ink-2">{l}</span>
            <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={v} onChange={(e) => void db.meta.put({ key: k, value: e.target.checked })} />
          </label>
        ))}
        <p className="text-[12px] text-ink-3">Météo : Open-Meteo, gratuit, sans compte ; seul le lieu part (la ville pour une adresse), jamais le titre de l’événement. Jarvis reçoit au plus 1 500 signes de la fiche avec chaque demande, et une relecture par semaine (Haiku, moins d’un centime).</p>
      </div>
    </div>
  )
}
