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
    const rows = await db.meta.bulkGet(['lifeWatch'])
    return { watch: rows[0]?.value as { at: string; points: WatchPoint[] } | undefined }
  }, [], { watch: undefined as { at: string; points: WatchPoint[] } | undefined })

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
    <div className="space-y-3">
      <p className="text-[12.5px] text-ink-3">Proches, anniversaires, papiers, logement, santé. Les dates deviennent des rappels. Le fichier reste sur l’iPhone ; Jarvis en lit un extrait si tu l’autorises.</p>
      <textarea
        aria-label="Mon contexte"
        className="field min-h-[200px] font-mono text-[13px] leading-snug"
        value={value}
        placeholder="Touche « Modèle » pour partir d’une trame."
        maxLength={LIFE_MAX}
        onChange={(e) => { setText(e.target.value); setDirty(true) }}
      />
      <div className="grid grid-cols-2 gap-2">
        <Button variant="primary" className={value.trim() ? 'col-span-2' : ''} disabled={!dirty || busy} onClick={() => void save()}>{busy ? '…' : 'Enregistrer'}</Button>
        {!value.trim() && <Button onClick={() => { setText(LIFE_TEMPLATE); setDirty(true) }}>Modèle</Button>}
        <Button variant="ghost" disabled={!value.trim()} onClick={() => void exportTxt()}>Exporter</Button>
        <Button variant="ghost" onClick={() => fileRef.current?.click()}>Importer</Button>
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
    </div>
  )
}
