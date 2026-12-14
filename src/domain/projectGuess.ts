/**
 * V0.35 : à quel projet appartient ce texte ? (tâche créée par Jarvis, note qu'on vient d'écrire)
 *
 * Sans IA, à 0 € : chaque projet a son vocabulaire, fait de ce qu'il contient déjà (nom, étapes, titres de
 * tâches, notes, éléments de listes). « Les billets à Rajadamnern… Kru Dam… bahts » tombe dans Thaïlande
 * parce que ces mots n'existent que là. Un mot partagé par plusieurs projets compte peu ; le nom du projet
 * ou d'une étape compte double. On ne propose rien en cas de doute (deux projets proches, un seul mot faible).
 */
import type { List, ListItem, Note, Project, Task } from '../db/types'
import { normalizePhrase } from '../lib/text'

export interface ProjectData { projects: Project[]; tasks?: Task[]; notes?: Note[]; lists?: List[]; listItems?: ListItem[] }
export interface ProjectGuess { project: Project; score: number; words: string[] }

const STOP = new Set([
  'avec', 'pour', 'dans', 'sans', 'chez', 'avant', 'apres', 'depuis', 'pendant', 'entre', 'vers', 'sous', 'leur', 'leurs', 'notre', 'votre', 'cette', 'celui',
  'celle', 'comme', 'mais', 'donc', 'plus', 'moins', 'tres', 'tout', 'tous', 'toute', 'toutes', 'faire', 'fait', 'faut', 'etre', 'avoir', 'peut', 'prendre',
  'prenez', 'passer', 'passez', 'ecrire', 'ecrivez', 'envoyer', 'acheter', 'reserver', 'appeler', 'demander', 'verifier', 'penser', 'lundi', 'mardi',
  'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche', 'demain', 'semaine', 'heure', 'heures', 'matin', 'soir', 'janvier', 'fevrier', 'avril', 'juillet',
  'aout', 'septembre', 'octobre', 'novembre', 'decembre', 'environ', 'projet', 'tache', 'taches', 'note', 'notes', 'liste', 'meme', 'autre', 'autres',
  'place', 'aussi', 'encore', 'quand', 'alors', 'ainsi', 'deja', 'bien', 'chose', 'choses', 'temps', 'jour', 'jours', 'mois', 'annee', 'horaire',
])
/** Mots d'au moins 5 lettres, sans accents ni pluriel simple : « Rajadamnern », « bahts » → « baht ». */
export function keywords(text: string): string[] {
  return [...new Set(normalizePhrase(text).split(' ').filter((w) => w.length >= 5 && !/^\d+$/.test(w) && !STOP.has(w)).map((w) => w.replace(/(?<=\w{4})s$/, '')))]
}

const MAX_NOTE = 3000

export function guessProject(text: string, data: ProjectData): ProjectGuess | undefined {
  const projects = data.projects.filter((p) => !p.deletedAt && p.status !== 'done')
  if (!projects.length) return undefined
  const asked = keywords(text)
  if (!asked.length) return undefined
  const strong = new Map<string, Set<string>>()
  const vocab = new Map<string, Set<string>>()
  for (const p of projects) {
    strong.set(p.id, new Set(keywords([p.name, ...(p.stages ?? []).map((s) => s.name)].join(' '))))
    const lists = (data.lists ?? []).filter((l) => l.projectId === p.id && !l.deletedAt)
    const listIds = new Set(lists.map((l) => l.id))
    const parts = [
      p.description ?? '',
      ...(data.tasks ?? []).filter((t) => t.projectId === p.id && !t.deletedAt).map((t) => `${t.title} ${t.details ?? ''}`),
      ...(data.notes ?? []).filter((n) => n.projectId === p.id && !n.deletedAt).map((n) => `${n.title} ${n.body.slice(0, MAX_NOTE)}`),
      ...lists.map((l) => l.name),
      ...(data.listItems ?? []).filter((i) => listIds.has(i.listId) && !i.deletedAt).map((i) => `${i.text} ${i.summary ?? ''}`),
    ]
    vocab.set(p.id, new Set(keywords(parts.join(' '))))
  }
  // Rareté : un mot présent dans un seul projet vaut 1, dans deux 0,5…
  const spread = (w: string) => projects.filter((p) => vocab.get(p.id)!.has(w) || strong.get(p.id)!.has(w)).length
  const scored = projects.map((p) => {
    const hit: string[] = []
    let score = 0
    for (const w of asked) {
      const s = strong.get(p.id)!.has(w), v = vocab.get(p.id)!.has(w)
      if (!s && !v) continue
      hit.push(w)
      score += (s ? 2 : 1) / spread(w)
    }
    return { project: p, score, words: hit }
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score)
  const best = scored[0]
  if (!best) return undefined
  // Assez sûr : le nom du projet (ou d'une étape), ou deux mots propres à ce projet ; et nettement devant le suivant
  // Un nom propre rare (« Rajadamnern ») suffit à lui seul : capitalisé dans le texte (hors premier mot), propre à ce projet
  const proper = new Set(keywords(text.split(/\s+/).slice(1).filter((w) => /^\p{Lu}/u.test(w)).join(' ')))
  const sure = best.score >= 2 || best.words.some((w) => proper.has(w) && w.length >= 7 && spread(w) === 1)
  const clear = !scored[1] || best.score >= scored[1].score * 2
  return sure && clear ? best : undefined
}
