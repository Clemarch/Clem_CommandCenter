/** Réglage de l'autopilote (V0.42) : plan du jour préparé chaque matin, marge autour des rendez-vous, rythme appris. */
import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { BUFFER_MIN, energyLabel, paceLabel } from '../../domain/rules/autopilot'
import { Choice, Toggle } from './SettingsUi'
import type { Rhythm } from '../../domain/rhythm'

const BUFFERS = [0, 5, 10, 15]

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
    <>
      <Toggle label="Plan du jour chaque matin" hint="Jarvis le prépare à ta première ouverture." checked={conf.on} onChange={(v) => void db.meta.put({ key: 'autoplan', value: v })} />
      {/* V0.44 : carte écartée ; l'interrupteur ne reste que pour qui l'a remise */}
      {conf.nowCard && <Toggle label="Carte « Maintenant » sur l’accueil" checked onChange={(v) => void db.meta.put({ key: 'nowCard', value: v })} />}
      <Choice label="Marge autour des rendez-vous" value={conf.buffer} onChange={(n) => void setBuffer(n)} options={BUFFERS.map((n) => [n, n ? `${n} min` : 'Aucune'] as const)} />
      {rhythm && (rhythm.pace.samples >= 3 || rhythm.energy) && (
        <p className="text-[12.5px] text-ink-3" aria-label="Ton rythme appris">
          Ton rythme appris :{' '}
          {rhythm.pace.samples >= 3 && <>tu mets <span className="num">{paceLabel(rhythm.pace.factor)}</span></>}
          {rhythm.pace.samples >= 3 && rhythm.energy && ' · '}
          {rhythm.energy && <>tes meilleures heures : <span className="num">{energyLabel(rhythm.energy)}</span></>}.
        </p>
      )}
    </>
  )
}
