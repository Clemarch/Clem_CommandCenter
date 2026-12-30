/**
 * Mémoire de Jarvis (V0.23) : ce qu'il sait de toi, en phrases courtes que tu peux lire, corriger ou effacer
 * (Réglages › Jarvis). Envoyée à l'IA avec chaque demande : préférences, vocabulaire, habitudes.
 * « Jarvis, retiens que le projet Finnois s'appelle Finlande 2026 » l'enrichit.
 */
import { getMeta, setMeta } from '../actions'
import { nowIso } from '../../lib/ids'

export interface Fact { text: string; at: string }
export const MEMORY_MAX = 40
const KEY = 'jarvisMemory'

export async function getMemory(): Promise<Fact[]> {
  return (await getMeta<Fact[]>(KEY)) ?? []
}

const clean = (t: string) => t.replace(/\s+/g, ' ').trim().replace(/^que\s+/i, '').replace(/[.\s]+$/, '').slice(0, 220)
const fold = (t: string) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')

/** Ajoute un fait (le plus récent en tête) ; un fait identique remonte au lieu d'être doublé. */
export async function addFact(text: string): Promise<{ fact: Fact; undo: () => Promise<void> }> {
  const before = await getMemory()
  const fact = { text: clean(text), at: nowIso() }
  const t = fact.text[0]?.toUpperCase() + fact.text.slice(1)
  fact.text = t
  await setMeta(KEY, [fact, ...before.filter((f) => fold(f.text) !== fold(t))].slice(0, MEMORY_MAX))
  return { fact, undo: async () => { await setMeta(KEY, before) } }
}

export async function updateFact(at: string, text: string): Promise<void> {
  const t = clean(text)
  const all = await getMemory()
  await setMeta(KEY, t ? all.map((f) => (f.at === at ? { ...f, text: t } : f)) : all.filter((f) => f.at !== at))
}

export async function removeFact(at: string): Promise<void> {
  await setMeta(KEY, (await getMemory()).filter((f) => f.at !== at))
}

/** « retiens que … », « souviens-toi que … », « mémorise que … » → le fait à retenir. */
export function parseRemember(text: string): string | null {
  const m = text.trim().match(/^(?:jarvis[,\s]+)?(?:retiens|souviens[- ]toi|m[ée]morise|garde en t[êe]te|note bien|sache)\s+(?:bien\s+)?(?:que|qu['’])\s*(.{3,})$/i)
  return m ? clean(m[1].replace(/^qu['’]\s*/, '')) : null
}
