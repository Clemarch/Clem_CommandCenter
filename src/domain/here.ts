/**
 * V0.44 (n°28) : rappels par lieu. « En arrivant au supermarché », l'iPhone affiche ce qu'il y a à y faire.
 *
 * Une automatisation Raccourcis « Arriver à … » lance le script Scriptable « Cockpit Ici » avec un mot
 * (courses, pharmacie, bureau…). Le script lit le résumé que le Cockpit dépose déjà pour le widget
 * (casier « widget » de la boîte aux lettres) et montre une notification avec la liste.
 * Ce module calcule ce résumé par lieu, sans IA : la liste qui porte le nom du lieu (Courses), les tâches
 * avec le tag du lieu (#pharmacie) ou qui le nomment, les colis à retirer pour la poste ou le point relais.
 */
import type { List, ListItem, Task } from '../db/types'
import { stripAccents } from '../lib/text'

/** Lieux connus et leurs mots. La clé est le mot que l'automatisation passe au script. */
export const PLACES: Record<string, string[]> = {
  courses: ['courses', 'supermarche', 'magasin', 'carrefour', 'monoprix', 'franprix', 'lidl', 'leclerc', 'auchan', 'intermarche', 'casino', 'picard', 'super u', 'marche', 'epicerie'],
  pharmacie: ['pharmacie', 'parapharmacie', 'medicament', 'ordonnance'],
  bureau: ['bureau', 'travail', 'boulot', 'taf'],
  maison: ['maison', 'chez moi', 'domicile', 'appart', 'appartement'],
  colis: ['colis', 'poste', 'relais', 'point relais', 'consigne', 'locker', 'mondial relay', 'chronopost'],
  bricolage: ['bricolage', 'brico', 'leroy merlin', 'castorama', 'quincaillerie'],
  gare: ['gare', 'train', 'aeroport', 'avion'],
  boulangerie: ['boulangerie', 'pain'],
}

const n0 = (s: string) => ` ${stripAccents(s.toLowerCase()).replace(/[^a-z0-9]+/g, ' ').trim()} `
const has = (text: string, words: string[]) => { const t = n0(text); return words.some((w) => t.includes(` ${w} `)) }

/** Le lieu dit par l'automatisation (« Supermarché », « courses », « Carrefour City ») → sa clé. */
export function placeKey(said: string): string | undefined {
  const t = n0(said)
  for (const [k, words] of Object.entries(PLACES)) if (t.includes(` ${k} `) || words.some((w) => t.includes(` ${w} `))) return k
  const free = t.trim()
  return free ? free.replace(/\s+/g, '-') : undefined
}

export type Here = Record<string, string[]>

/** Ce qu'il y a à faire dans chaque lieu connu (au plus 10 lignes par lieu), plus les tags libres « #lieu ». */
export function hereSnapshot(input: { tasks: Task[]; lists: List[]; items: ListItem[] }): Here {
  const open = input.tasks.filter((t) => !t.deletedAt && (t.status === 'active' || t.status === 'drift'))
  const out: Here = {}
  for (const [k, words] of Object.entries(PLACES)) {
    const all = [k, ...words]
    const lines: string[] = []
    for (const l of input.lists.filter((x) => !x.deletedAt && has(x.name, all))) {
      for (const i of input.items.filter((x) => x.listId === l.id && !x.done && !x.deletedAt).slice(0, 10)) lines.push(i.text.slice(0, 60))
    }
    for (const t of open) {
      const tags = (t.tags ?? []).map((g) => stripAccents(g.toLowerCase()))
      if (tags.some((g) => all.includes(g)) || has(t.title, words.filter((w) => w.length >= 5 || w === k))) lines.push(t.title.slice(0, 60))
    }
    const uniq = [...new Set(lines)].slice(0, 10)
    if (uniq.length) out[k] = uniq
  }
  // Tags libres de lieu : « #lieu-garage » → clé « garage »
  for (const t of open) for (const g of t.tags ?? []) {
    const m = stripAccents(g.toLowerCase()).match(/^(?:lieu|ici|a)-(.+)$/)
    if (!m) continue
    const k = m[1]
    out[k] = [...new Set([...(out[k] ?? []), t.title.slice(0, 60)])].slice(0, 10)
  }
  return out
}
