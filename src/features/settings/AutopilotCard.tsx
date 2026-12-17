/** Réglage de l'autopilote (V0.42) : plan du jour préparé chaque matin, marge autour des rendez-vous, rythme appris. */
import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { BUFFER_MIN, energyLabel, paceLabel } from '../../domain/rules/autopilot'
import type { Rhythm } from '../../domain/rhythm'

const BUFFERS = [0, 5, 10, 15] as const

export function AutopilotCard() {
  const conf = useLiveQuery(async () => {
    const rows = await db.meta.bulkGet(['autoplan', 'bufferMin', 'nowCard'])
    return { on: rows[0]?.value !== false, buffer: (rows[1]?.value as number | undefined) ?? BUFFER_MIN, nowCard: rows[2]?.value === true }
  }, [], { on: true, buffer: BUFFER_MIN, nowCard: false })
  const [rhythm, setRhythm] = useState<Rhythm | null>(null)
  useEffect(() => { void import('../../domain/rhythm').then((m) => m.loadRhythm()).then(setRhythm).catch(() => {}) }, [])
  const setBuffer = async (n: number) => {
    await db.meta.put({ key: 'bufferMin', value: n })
    void import('../../domain/rhythm').then((m) => m.forgetRhythm())
  }
  return (
    <div className="space-y-2.5">
      <label className="flex items-center justify-between gap-3">
        <span className="text-[15px]">Autopilote : plan du jour chaque matin</span>
        <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={conf.on} onChange={(e) => void db.meta.put({ key: 'autoplan', value: e.target.checked })} />
      </label>
      {/* V0.44 : la carte « Maintenant » de l'accueil est masquée par défaut (fonction n°33 écartée) */}
      <label className="flex items-center justify-between gap-3">
        <span className="text-[15px]">Carte « Maintenant » sur l’accueil</span>
        <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={conf.nowCard} onChange={(e) => void db.meta.put({ key: 'nowCard', value: e.target.checked })} />
      </label>
      <div>
        <div className="mb-1.5 text-[14px] text-ink-2">Marge autour des rendez-vous</div>
        <div className="segmented" role="radiogroup" aria-label="Marge autour des rendez-vous">
          {BUFFERS.map((n) => <button key={n} type="button" aria-pressed={conf.buffer === n} onClick={() => void setBuffer(n)}>{n ? `${n} min` : 'Aucune'}</button>)}
        </div>
      </div>
      <p className="text-[12.5px] text-ink-3">
        {conf.on ? 'À ta première ouverture de la matinée, Jarvis prépare le plan du jour et te le propose (en Autonome, il le pose, avec Annuler). ' : 'Le plan du jour reste à la demande (« organise ma journée »). '}
        Un rendez-vous ajouté recale les tâches avec la même marge.
      </p>
      {rhythm && (
        <p className="text-[12.5px] text-ink-3" aria-label="Ton rythme appris">
          Ton rythme appris :{' '}
          {rhythm.pace.samples >= 3 ? <>tu mets <span className="num">{paceLabel(rhythm.pace.factor)}</span> (sur {rhythm.pace.samples} tâches suivies en focus), les durées sont corrigées</> : <>les durées réelles s’apprennent avec le focus ({rhythm.pace.samples}/3 tâches suivies)</>}
          {' · '}
          {rhythm.energy ? <>tes meilleures heures : <span className="num">{energyLabel(rhythm.energy)}</span>, le travail important y va d’abord</> : 'tes meilleures heures apparaîtront après quelques jours de tâches cochées'}.
        </p>
      )}
    </div>
  )
}
