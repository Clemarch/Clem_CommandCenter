/**
 * Mots-règles (V0.24) : des mots qui ne vont jamais dans un titre, mais qui règlent quelque chose.
 * « hyper important » → importance max ; « tâche continue » → fil continu ; « parfois » → fil relancé tous les 7 jours ;
 * « vite fait » → 15 min. La liste est modifiable dans Réglages › Jarvis › Mots-règles, appliquée par Jarvis local
 * et envoyée à Claude avec chaque demande.
 */
import { stripAccents } from '../../lib/text'
import type { Level } from './types'

export type WordEffect = 'intensity' | 'importance' | 'urgency' | 'thread' | 'duration' | 'tag'
export interface WordRule {
  /** Le mot ou l'expression, tel qu'on le dit (« hyper », « de temps en temps »). */
  word: string
  effect: WordEffect
  /** intensité / importance / urgence : 0 à 3 ; fil : relance en jours (0 = par défaut) ; durée : minutes ; tag : le tag. */
  value?: number | string
}

export const DEFAULT_WORD_RULES: WordRule[] = [
  ...['hyper', 'très', 'super', 'méga', 'ultra', 'vraiment', 'extrêmement', 'trop'].map((word) => ({ word, effect: 'intensity' as const, value: 3 })),
  ...['assez', 'plutôt', 'relativement'].map((word) => ({ word, effect: 'intensity' as const, value: 2 })),
  ...['un peu', 'moyennement'].map((word) => ({ word, effect: 'intensity' as const, value: 1 })),
  ...['pas', 'pas très', 'pas du tout'].map((word) => ({ word, effect: 'intensity' as const, value: 0 })),
  { word: 'prioritaire', effect: 'importance', value: 3 },
  { word: 'en continu', effect: 'thread', value: 0 },
  { word: 'continue', effect: 'thread', value: 0 },
  { word: 'au long cours', effect: 'thread', value: 0 },
  { word: 'parfois', effect: 'thread', value: 7 },
  { word: 'de temps en temps', effect: 'thread', value: 7 },
  { word: 'souvent', effect: 'thread', value: 2 },
  { word: 'vite fait', effect: 'duration', value: 15 },
  { word: 'gros morceau', effect: 'duration', value: 120 },
]

export const EFFECT_LABEL: Record<WordEffect, string> = {
  intensity: 'Intensité (devant important / urgent)', importance: 'Importance', urgency: 'Urgence', thread: 'Fil continu', duration: 'Durée', tag: 'Tag',
}

const fold = (s: string) => stripAccents(s.toLowerCase()).replace(/[’‘]/g, "'")
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export interface WordRuleResult { text: string; thread?: boolean; nudgeEveryDays?: number; durationMin?: number; tags: string[]; importance?: Level; urgency?: Level }

/**
 * Applique les mots-règles autres que les intensités (celles-ci sont lues avec « important » / « urgent »).
 * Le texte simplifié garde la même longueur que l'original : on coupe aux mêmes positions.
 */
export function applyWordRules(text: string, rules: WordRule[]): WordRuleResult {
  let t = text
  const out: WordRuleResult = { text, tags: [] }
  // Les expressions longues d'abord (« de temps en temps » avant « temps »)
  for (const r of [...rules].filter((x) => x.effect !== 'intensity').sort((a, b) => b.word.length - a.word.length)) {
    const w = fold(r.word.trim())
    if (!w) continue
    // « continue de trier… » : le mot et sa préposition sortent ensemble
    const re = new RegExp(`(?:^|(?<=[\\s,(]))(?:(?:une|un|la|le|en|de facon|de maniere) )?${esc(w)}(?:e|s|es)?(?: (?:de|d'|a))?(?=$|[\\s,.;:!?)])`)
    const m = fold(t).match(re)
    if (!m) continue
    t = (t.slice(0, m.index) + ' ' + t.slice((m.index ?? 0) + m[0].length)).replace(/\s{2,}/g, ' ')
    const v = typeof r.value === 'number' ? r.value : Number(r.value)
    if (r.effect === 'thread') { out.thread = true; if (v > 0) out.nudgeEveryDays = v }
    else if (r.effect === 'duration' && v > 0) out.durationMin = v
    else if (r.effect === 'importance' && v >= 0 && v <= 3) out.importance = v as Level
    else if (r.effect === 'urgency' && v >= 0 && v <= 3) out.urgency = v as Level
    else if (r.effect === 'tag' && r.value) out.tags.push(String(r.value).replace(/^#/, ''))
  }
  out.text = t.trim()
  return out
}

/** Les intensités, pour lire « hyper important » : mot (sans accents) → niveau. */
export function intensities(rules: WordRule[]): Array<[string, Level]> {
  return rules.filter((r) => r.effect === 'intensity').map((r) => [fold(r.word.trim()), Math.max(0, Math.min(3, Number(r.value ?? 2))) as Level] as [string, Level])
    .filter(([w]) => w).sort((a, b) => b[0].length - a[0].length)
}

/** Une ligne pour Claude : « hyper = intensité 3 ; parfois = fil continu, relance 7 j ; … ». */
export function wordRulesForAi(rules: WordRule[]): string {
  const say = (r: WordRule) => {
    const v = r.value
    switch (r.effect) {
      case 'intensity': return `intensité ${v} devant important/urgent`
      case 'importance': return `importance ${v}`
      case 'urgency': return `urgence ${v}`
      case 'thread': return Number(v) > 0 ? `fil continu relancé tous les ${v} j` : 'fil continu'
      case 'duration': return `durée ${v} min`
      case 'tag': return `tag #${String(v).replace(/^#/, '')}`
    }
  }
  return rules.map((r) => `« ${r.word} » = ${say(r)}`).join(' ; ')
}

export async function getWordRules(): Promise<WordRule[]> {
  const { currentDb } = await import('../actions')
  const v = (await currentDb().meta.get('wordRules'))?.value as WordRule[] | undefined
  return Array.isArray(v) ? v : DEFAULT_WORD_RULES
}

export async function setWordRules(rules: WordRule[] | null): Promise<void> {
  const { currentDb } = await import('../actions')
  if (rules === null) await currentDb().meta.delete('wordRules')
  else await currentDb().meta.put({ key: 'wordRules', value: rules.filter((r) => r.word.trim()) })
}
