/**
 * Tableau de bord du Cockpit (V0.36) : tout ce qui doit marcher sans que tu y penses, d'un coup d'œil.
 * Budget de l'IA (cible 5 $/mois, plafond du Worker), boîtes e-mail, synchro, notifications.
 */
import { getDaysInMonth } from 'date-fns'
import type { AiMonth } from './jarvis/ai'

/** Budget visé chaque mois (le plafond dur du Worker est AI_MONTHLY_CAP, 10 $ par défaut). */
export const AI_TARGET_USD = 5

export type Tone = 'ok' | 'warn' | 'bad'

/** Où finira le mois au rythme actuel (les premiers jours, le rythme compte au moins 3 jours pour ne pas affoler). */
export function budgetOutlook(m: AiMonth, now: Date = new Date()): { usd: number; projected: number; target: number; cap: number; share: number; tone: Tone; label: string } {
  const day = now.getDate()
  const days = getDaysInMonth(now)
  const projected = day >= days ? m.usd : (m.usd / Math.max(3, day)) * days
  const cap = m.cap > 0 ? m.cap : Infinity
  const tone: Tone = m.usd >= cap || projected > cap ? 'bad' : projected > AI_TARGET_USD ? 'warn' : 'ok'
  const usd = (n: number) => `${n < 0.01 ? '0' : n.toFixed(2).replace('.', ',')} $`
  const label = tone === 'bad'
    ? (m.usd >= cap ? `Plafond atteint (${usd(cap)}) : Claude est coupé jusqu’au 1er, Jarvis local continue` : `Au rythme actuel, ${usd(projected)} ce mois : au-delà du plafond de ${usd(cap)}`)
    : tone === 'warn' ? `Au rythme actuel, ${usd(projected)} ce mois : au-dessus des ${usd(AI_TARGET_USD)} visés` : `Au rythme actuel, ${usd(projected)} ce mois : dans le budget`
  return { usd: m.usd, projected, target: AI_TARGET_USD, cap: m.cap, share: Math.min(1, m.usd / (Number.isFinite(cap) ? cap : AI_TARGET_USD * 2)), tone, label }
}

/** Synchro : en retard au-delà de 30 min quand l'app est utilisée (elle synchronise toutes les 5 min, app ouverte). */
export function syncTone(lastSyncAt: string | undefined, lastError: string | undefined, now: Date = new Date()): Tone {
  if (lastError) return 'bad'
  if (!lastSyncAt) return 'warn'
  return now.getTime() - new Date(lastSyncAt).getTime() > 24 * 3600_000 ? 'warn' : 'ok'
}
