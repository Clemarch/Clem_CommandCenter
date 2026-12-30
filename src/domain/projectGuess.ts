/**
 * V0.35 : à quel projet appartient ce texte ? (tâche créée par Jarvis, note qu'on vient d'écrire)
 *
 * Sans IA, à 0 € : chaque projet a son vocabulaire, fait de ce qu'il contient déjà (nom, étapes, titres de
 * tâches, notes, éléments de listes). « Les billets à Olympiastadion… Coach Ville… markkas » tombe dans Finlande
 * parce que ces mots n'existent que là. Un mot partagé par plusieurs projets compte peu ; le nom du projet
 * ou d'une étape compte double. On ne propose rien en cas de doute (deux projets proches, un seul mot faible).
 */
import type { List, ListItem, Note, Project, Task } from '../db/types'
import { normalizePhrase } from '../lib/text'
import { fitsProject } from './countries'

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
/** Mots d'au moins 5 lettres, sans accents ni pluriel simple : « Olympiastadion », « markkas » → « markka ». */
export function keywords(text: string): string[] {
  return [...new Set(normalizePhrase(text).split(' ').filter((w) => w.length >= 5 && !/^\d+$/.test(w) && !STOP.has(w)).map((w) => w.replace(/(?<=\w{4})s$/, '')))]
}

const MAX_NOTE = 3000

/**
 * V0.47.2 : noms propres de plusieurs mots (« Vanha Rauma », « Cap Hanko », « Kirkko Kamppi ») tirés du contenu d'un projet.
 * `keywords` ignore les mots de moins de 5 lettres : « mai » disparaissait, et « vanha » seul ne suffisait pas.
 */
const PROPER = /\p{Lu}[\p{L}'’-]*(?:[ -]\p{Lu}[\p{L}'’-]*)+/gu
const NOT_NAME = /^(?:le|la|les|l|un|une|des|du|de|d|mon|ma|mes|ton|ta|tes|son|sa|ses|on|je|il|elle|nous|jour|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche) /
export function placeNames(text: string): string[] {
  return [...new Set([...text.matchAll(PROPER)].map((m) => normalizePhrase(m[0])).filter((n) => n.length >= 6 && n.split(' ').length <= 4 && !NOT_NAME.test(n)))]
}

export function guessProject(text: string, data: ProjectData): ProjectGuess | undefined {
  const r = rankProjects(text, data)
  return r.sure ? r.scored[0] : undefined
}

/**
 * V0.60 : plusieurs projets possibles, du plus probable au moins probable (3 au plus). Quand le meilleur n'est pas
 * sûr, on propose quand même les candidats sérieux au lieu de rien (ou d'un seul, faux) : à toi de choisir,
 * ou de créer un projet. `sure` : le premier est assez sûr pour être proposé seul en premier.
 */
export function projectChoices(text: string, data: ProjectData, max = 3): { choices: ProjectGuess[]; sure: boolean } {
  const { scored, sure } = rankProjects(text, data)
  const best = scored[0]
  if (!best) return { choices: [], sure: false }
  // Un candidat sérieux : au moins un mot propre au projet, ou le tiers du meilleur
  const choices = scored.filter((x, i) => i === 0 ? sure || x.score >= 0.75 : x.score >= 0.75 && x.score >= best.score * 0.3).slice(0, max)
  return { choices, sure }
}

function rankProjects(text: string, data: ProjectData): { scored: ProjectGuess[]; sure: boolean } {
  const none = { scored: [] as ProjectGuess[], sure: false }
  const projects = data.projects.filter((p) => !p.deletedAt && p.status !== 'done' && fitsProject(text, p))
  if (!projects.length) return none
  const asked = keywords(text)
  if (!asked.length) return none
  const strong = new Map<string, Set<string>>()
  const vocab = new Map<string, Set<string>>()
  const names = new Map<string, Set<string>>(), signature = new Map<string, Set<string>>()
  for (const p of projects) {
    strong.set(p.id, new Set(keywords([p.name, ...(p.stages ?? []).map((s) => s.name)].join(' '))))
    const lists = (data.lists ?? []).filter((l) => l.projectId === p.id && !l.deletedAt)
    const listIds = new Set(lists.map((l) => l.id))
    const parts = [
      p.description ?? '',
      ...(data.tasks ?? []).filter((t) => t.projectId === p.id && !t.deletedAt).map((t) => `${t.title} ${t.details ?? ''}`),
      // V0.48 : un carnet compte passage par passage (chacun vient d'une note), pas comme une seule note
      ...(data.notes ?? []).filter((n) => n.projectId === p.id && !n.deletedAt).flatMap((n) => (n.notebook ? n.body.split(/\n(?=### )/).slice(0, 200).map((b) => b.slice(0, MAX_NOTE)) : [`${n.title} ${n.body.slice(0, MAX_NOTE)}`])),
      ...lists.map((l) => l.name),
      ...(data.listItems ?? []).filter((i) => listIds.has(i.listId) && !i.deletedAt).map((i) => `${i.text} ${i.summary ?? ''}`),
    ]
    vocab.set(p.id, new Set(keywords(parts.join(' '))))
    // Un nom propre compte s'il est celui du projet ou d'une étape, ou s'il revient dans au moins 2 éléments du projet
    const nameCount = new Map<string, number>()
    for (const part of parts) for (const n of placeNames(part)) nameCount.set(n, (nameCount.get(n) ?? 0) + 1)
    names.set(p.id, new Set([...placeNames([p.name, ...(p.stages ?? []).map((x) => x.name)].join(' . ')), ...[...nameCount].filter(([, c]) => c >= 2).map(([n]) => n)]))
    // Mot « signature » : présent dans au moins 3 éléments du projet (notes, tâches…)
    const count = new Map<string, number>()
    for (const part of parts) for (const w of keywords(part)) count.set(w, (count.get(w) ?? 0) + 1)
    signature.set(p.id, new Set([...count].filter(([, n]) => n >= 3).map(([w]) => w)))
  }
  const said = ` ${normalizePhrase(text)} `
  const nameSpread = (n: string) => projects.filter((p) => names.get(p.id)!.has(n)).length
  // Rareté : un mot présent dans un seul projet vaut 1, dans deux 0,5…
  const spread = (w: string) => projects.filter((p) => vocab.get(p.id)!.has(w) || strong.get(p.id)!.has(w)).length
  const scored = projects.map((p) => {
    const hit: string[] = []
    let score = 0
    for (const w of asked) {
      const s = strong.get(p.id)!.has(w), v = vocab.get(p.id)!.has(w)
      if (!s && !v) continue
      hit.push(w)
      // Mot « signature » du projet (dans 3 éléments au moins) : un indice plus fort qu'un mot croisé une fois
      score += (s ? 2 : signature.get(p.id)!.has(w) ? 1.5 : 1) / spread(w)
    }
    // Un nom de lieu du projet cité tel quel (« vanha rauma », même en minuscules) vaut le nom du projet
    for (const n of names.get(p.id)!) {
      if (!said.includes(` ${n} `)) continue
      hit.push(n)
      score += 2 / nameSpread(n)
    }
    return { project: p, score, words: hit }
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score)
  const best = scored[0]
  if (!best) return none
  // Assez sûr : le nom du projet (ou d'une étape), ou deux mots propres à ce projet ; et nettement devant le suivant
  // Un nom propre rare (« Olympiastadion ») suffit à lui seul : capitalisé dans le texte (hors premier mot), propre à ce projet
  const proper = new Set(keywords(text.split(/\s+/).slice(1).filter((w) => /^\p{Lu}/u.test(w)).join(' ')))
  const sure = best.score >= 2 || best.words.some((w) => proper.has(w) && w.length >= 7 && spread(w) === 1)
  const clear = !scored[1] || best.score >= scored[1].score * 2
  return { scored, sure: sure && clear }
}
