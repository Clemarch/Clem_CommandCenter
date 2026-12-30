/** V0.44 : lecture et écriture de « Mon contexte » (sur l'iPhone, dans la base locale, comprise dans les sauvegardes). */
import { getMeta, setMeta } from '../actions'
import { LIFE_KEY, LIFE_MAX, lifeForAi } from './context'

export async function getLife(): Promise<string> {
  return (await getMeta<string>(LIFE_KEY)) ?? ''
}

export async function setLife(text: string): Promise<void> {
  await setMeta(LIFE_KEY, text.slice(0, LIFE_MAX))
  await setMeta('lifeUpdatedAt', new Date().toISOString())
  // Les dates sont relues dès l'enregistrement (pas le lendemain)
  await setMeta('lifeDailyDay', null)
}

/** Résumé pour Jarvis (vide si la fiche n'est pas remplie, ou si « l'IA peut lire ma fiche » est coupé). */
export async function lifeSummary(): Promise<string> {
  if ((await getMeta<boolean>('lifeForAi')) === false) return ''
  return lifeForAi(await getLife())
}

export interface LifeSettings {
  /** Anniversaires et échéances posés dans le Calendrier (oui par défaut). */
  calendar: boolean
  /** Météo des sorties (oui par défaut). */
  weather: boolean
  /** Fiche envoyée à Jarvis avec les demandes (oui par défaut). */
  ai: boolean
}

export async function getLifeSettings(): Promise<LifeSettings> {
  const [calendar, weather, ai] = await Promise.all([getMeta<boolean>('lifeCalendar'), getMeta<boolean>('weatherOn'), getMeta<boolean>('lifeForAi')])
  return { calendar: calendar !== false, weather: weather !== false, ai: ai !== false }
}
