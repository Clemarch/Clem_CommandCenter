/**
 * V0.40 : mesure réelle. À chaque lancement, le temps jusqu'à l'accueil affiché est noté sur l'iPhone
 * (20 derniers, dans le stockage local : aucune écriture en base au démarrage) ; « État du Cockpit » en tire
 * la médiane et prévient si une nouvelle version démarre nettement plus lentement que les précédentes.
 */
import type { Tone } from '../domain/health'

export interface Launch { at: string; ms: number; v: string }
const KEY = 'cockpit.launches'
const KEEP = 20

export function readLaunches(store: Pick<Storage, 'getItem'> = localStorage): Launch[] {
  try {
    const x = JSON.parse(store.getItem(KEY) ?? '[]') as unknown
    return Array.isArray(x) ? x.filter((l): l is Launch => typeof l?.ms === 'number' && typeof l?.v === 'string' && typeof l?.at === 'string') : []
  } catch { return [] }
}

let noted = false
/** Note le lancement en cours (une fois par chargement de page), juste après le premier affichage de l'accueil. */
export function noteLaunch(version: string, now: () => number = () => performance.now(), store: Storage = localStorage): void {
  if (noted) return
  noted = true
  requestAnimationFrame(() => {
    const ms = Math.round(now())
    // Une app restée longtemps en arrière-plan ne compte pas : ce n'est pas un démarrage
    if (ms <= 0 || ms > 60_000) return
    try { store.setItem(KEY, JSON.stringify([...readLaunches(store), { at: new Date().toISOString(), ms, v: version }].slice(-KEEP))) } catch { /* stockage plein : on ne mesure pas */ }
  })
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }

export interface StartupStats { median: number; last: number; n: number; tone: Tone; slower?: { version: string; ratio: number } }
/** Médiane des lancements, voyant (vert sous 1,5 s, orange sous 3 s) et alerte si la version actuelle ralentit de 30 % ou plus. */
export function startupStats(xs: Launch[]): StartupStats | null {
  if (!xs.length) return null
  const med = median(xs.map((l) => l.ms))
  const cur = xs[xs.length - 1].v
  const mine = xs.filter((l) => l.v === cur).map((l) => l.ms)
  const before = xs.filter((l) => l.v !== cur).map((l) => l.ms)
  let slower: StartupStats['slower']
  if (mine.length >= 3 && before.length >= 3) {
    const ratio = median(mine) / median(before)
    if (ratio >= 1.3) slower = { version: cur, ratio }
  }
  const tone: Tone = slower || med >= 3000 ? 'bad' : med >= 1500 ? 'warn' : 'ok'
  return { median: med, last: xs[xs.length - 1].ms, n: xs.length, tone, slower }
}

export const seconds = (ms: number) => `${(ms / 1000).toFixed(1).replace('.', ',')} s`
