import { useEffect, useState } from 'react'
import { db } from '../db/schema'
import { seed } from '../db/seed'
import { setMeta, sweepTasks, trackAppUsage, getMeta } from '../domain/actions'
import { nowIso } from '../lib/ids'

/** Démarrage : seed, persistance du stockage, Fil du Cockpit, passe de règles ; puis à chaque retour au premier plan. */
export function useBoot(): { ready: boolean; error?: string } {
  const [state, setState] = useState<{ ready: boolean; error?: string }>({ ready: false })
  useEffect(() => {
    let alive = true
    const tick = async () => {
      await trackAppUsage()
      await sweepTasks()
    }
    ;(async () => {
      try {
        await db.open()
        await seed(db)
        if (!(await getMeta('installedAt'))) await setMeta('installedAt', nowIso())
        if (navigator.storage?.persist && !(await navigator.storage.persisted?.())) {
          const granted = await navigator.storage.persist().catch(() => false)
          await setMeta('storagePersisted', granted)
        }
        await tick()
        if (alive) setState({ ready: true })
      } catch (e) {
        if (alive) setState({ ready: false, error: e instanceof Error ? e.message : String(e) })
      }
    })()
    const onVis = () => document.visibilityState === 'visible' && tick()
    document.addEventListener('visibilitychange', onVis)
    const iv = window.setInterval(tick, 5 * 60 * 1000)
    return () => { alive = false; document.removeEventListener('visibilitychange', onVis); window.clearInterval(iv) }
  }, [])
  return state
}

/** Horloge partagée (rafraîchit les sections chaque minute). */
export function useNow(intervalMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const iv = window.setInterval(() => setNow(new Date()), intervalMs)
    const onVis = () => document.visibilityState === 'visible' && setNow(new Date())
    document.addEventListener('visibilitychange', onVis)
    return () => { window.clearInterval(iv); document.removeEventListener('visibilitychange', onVis) }
  }, [intervalMs])
  return now
}
