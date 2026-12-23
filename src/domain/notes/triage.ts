/**
 * V0.35 : après chaque note, Jarvis propose de la ranger (sans IA, à 0 €) :
 * - le projet auquel elle appartient (vocabulaire du projet : nom, étapes, tâches, notes, listes) ;
 * - les notes qui parlent du même sujet, à réunir en une seule (même titre, ou beaucoup de mots forts en commun).
 */
import type { Note } from '../../db/types'
import { keywords, projectChoices, type ProjectData } from '../projectGuess'
import { noteTitle } from './organize'
import { normalizePhrase } from '../../lib/text'

export interface ProjectPick { id: string; name: string; emoji?: string; words: string[] }
export interface NoteTriage { project?: ProjectPick; /** V0.60 : tous les projets possibles (3 au plus), le plus probable d'abord ; `project` = le premier s'il est sûr. */ choices?: ProjectPick[]; twins: Array<{ note: Note; why: string }>; /** V0.36 : note longue (dictée…) sans résumé : nombre de mots. */ long?: number }

/** Au-delà, une note se relit mal sur l'iPhone : Jarvis propose un résumé en tête. */
export const LONG_NOTE_WORDS = 250

const MAX_TEXT = 4000
const textOf = (n: Pick<Note, 'title' | 'body'>) => `${n.title} ${n.body.slice(0, MAX_TEXT)}`

/** Mots forts en commun, part de la plus petite des deux notes (1 = l'une est contenue dans l'autre). */
export function overlap(a: Pick<Note, 'title' | 'body'>, b: Pick<Note, 'title' | 'body'>): { shared: string[]; ratio: number } {
  const ka = new Set(keywords(textOf(a))), kb = new Set(keywords(textOf(b)))
  const shared = [...ka].filter((w) => kb.has(w))
  return { shared, ratio: shared.length / Math.max(1, Math.min(ka.size, kb.size)) }
}

export function triageNote(note: Note, notes: Note[], data: ProjectData): NoteTriage {
  const out: NoteTriage = { twins: [] }
  const words = note.body.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length
  if (words >= LONG_NOTE_WORDS && !/^## Résumé/m.test(note.body)) out.long = words
  if (!note.projectId && textOf(note).trim().length >= 12) {
    // La note elle-même n'entre pas dans le vocabulaire (elle n'a pas de projet) : pas d'auto-confirmation
    const { choices, sure } = projectChoices(textOf(note), data)
    const picks = choices.map((g) => ({ id: g.project.id, name: g.project.name, emoji: g.project.emoji, words: g.words.slice(0, 3) }))
    if (picks.length) out.choices = picks
    if (sure && picks[0]) out.project = picks[0]
  }
  const title = normalizePhrase(noteTitle(note))
  for (const other of notes) {
    if (other.id === note.id || other.deletedAt) continue
    // Deux projets différents : pas le même sujet
    if (note.projectId && other.projectId && note.projectId !== other.projectId) continue
    const sameTitle = title.length >= 6 && normalizePhrase(noteTitle(other)) === title
    const o = overlap(note, other)
    if (sameTitle) out.twins.push({ note: other, why: 'même titre' })
    else if (o.shared.length >= 4 && o.ratio >= 0.45) out.twins.push({ note: other, why: `${o.shared.slice(0, 3).join(', ')}…` })
  }
  out.twins = out.twins.slice(0, 3)
  return out
}
