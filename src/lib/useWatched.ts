import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'

/**
 * Un calcul refait quand ce qu'il lit change. `useLiveQuery` seul perd la trace d'une lecture faite à travers plusieurs
 * modules : ici, `watch` lit directement les tables à suivre, et `compute` fait le reste à côté.
 */
export function useWatched<T>(watch: () => Promise<unknown>, compute: () => Promise<T>, deps: unknown[], first: T): T {
  const seen = useLiveQuery(watch, deps)
  const [value, setValue] = useState(first)
  useEffect(() => {
    if (seen === undefined) return
    let live = true
    void compute().then((v) => { if (live) setValue(v) }).catch(() => {})
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seen, ...deps])
  return value
}
