/**
 * V0.45 : même tâche notée deux fois avec d'autres mots, à peu de temps d'écart
 * (« Appeler le garage pour la révision » puis, 30 min plus tard, « Prendre rdv entretien voiture »).
 * Les doublons mot pour mot sont déjà fusionnés par « Ranger » (rules/duplicates) ; ici, le sens compte :
 * - candidats : deux tâches ouvertes créées à moins de 3 h d'écart, ces 14 derniers jours ;
 * - Haiku juge chaque paire une seule fois (verdict gardé), en un appel pour toutes les paires nouvelles ;
 * - sans IA : seulement les paires qui partagent au moins la moitié des mots forts ;
 * - rien n'est fusionné seul : le Cockpit propose « Fusionner », Annuler possible.
 */
import type { Task } from '../db/types'
import { currentDb, getMeta, setMeta } from './actions'
import { UndoLog } from './actions/undo'
import { mergeInto, similarTitles, subjectTokens } from './rules/duplicates'
import { nowIso } from '../lib/ids'
import type { AiEndpoint } from './jarvis/ai'

const GAP_MS = 3 * 3600_000
const RECENT_MS = 14 * 864e5
const META = 'dupeVerdicts'

export interface DupePair { a: Task; b: Task; key: string }
/** Verdict par paire : « same » = même chose, « diff » = différentes (ou refusé par toi). */
type Verdicts = Record<string, 'same' | 'diff'>

export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

/** Mots forts en commun, part de la plus courte des deux. */
function shared(a: string, b: string): number {
  const ta = subjectTokens(a), tb = new Set(subjectTokens(b))
  const common = ta.filter((w) => tb.has(w)).length
  return common / Math.max(1, Math.min(ta.length, tb.size))
}

/** Paires candidates : ouvertes, pas des fils, créées à moins de 3 h d'écart, récentes, pas déjà des doublons mot pour mot. */
export function candidatePairs(tasks: Task[], now: Date): DupePair[] {
  const live = tasks.filter((t) => !t.deletedAt && t.status === 'active' && t.kind === 'task' && now.getTime() - new Date(t.createdAt).getTime() < RECENT_MS)
    .sort((x, y) => x.createdAt.localeCompare(y.createdAt))
  const out: DupePair[] = []
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i], b = live[j]
      if (new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() > GAP_MS) break
      if (similarTitles(a.title, b.title)) continue
      // Deux projets différents : deux sujets différents
      if (a.projectId && b.projectId && a.projectId !== b.projectId) continue
      out.push({ a, b, key: pairKey(a.id, b.id) })
    }
  }
  return out.slice(-20)
}

/** Paires jugées « même chose » et encore ouvertes, à proposer. */
export async function likelyDuplicates(now: Date = new Date()): Promise<DupePair[]> {
  const tasks = await currentDb().tasks.filter((t) => !t.deletedAt && t.status === 'active').toArray()
  const verdicts = (await getMeta<Verdicts>(META)) ?? {}
  return candidatePairs(tasks, now).filter((p) => verdicts[p.key] === 'same')
}

const SYSTEM = `On te donne des paires de tâches d'une même personne, notées à peu de temps d'écart.
Pour chaque paire, dis si c'est LA MÊME action dite autrement (même but, même objet), ou deux actions différentes
(même sujet mais étapes différentes, objets différents = différentes). Dans le doute : différentes.
Réponds en JSON seul : {"same":[numéros des paires identiques]}.`

/**
 * Juge les paires nouvelles (une seule fois chacune). Un appel Haiku pour toutes, ou la règle locale sans IA.
 * Renvoie le nombre de paires « même chose » encore ouvertes.
 */
export async function checkLikelyDuplicates(opts: { ep?: AiEndpoint | null; now?: Date; fetchImpl?: typeof fetch } = {}): Promise<number> {
  const now = opts.now ?? new Date()
  const db = currentDb()
  const tasks = await db.tasks.filter((t) => !t.deletedAt && t.status === 'active').toArray()
  const verdicts = (await getMeta<Verdicts>(META)) ?? {}
  const fresh = candidatePairs(tasks, now).filter((p) => !verdicts[p.key])
  if (fresh.length) {
    let ep = opts.ep
    if (ep === undefined) { const { aiEndpoint } = await import('./jarvis/run'); ep = await aiEndpoint() }
    let same: Set<number> | null = null
    if (ep) {
      try {
        const { aiText } = await import('./jarvis/notesAi')
        const list = fresh.map((p, i) => `${i + 1}. « ${p.a.title.slice(0, 120)} »${p.a.details ? ` (${p.a.details.slice(0, 80)})` : ''}  /  « ${p.b.title.slice(0, 120)} »${p.b.details ? ` (${p.b.details.slice(0, 80)})` : ''}`).join('\n')
        const raw = await aiText({ ...ep, engine: 'auto' }, SYSTEM, list, { json: true, maxTokens: 120, fetchImpl: opts.fetchImpl, tier: 'fast', feature: 'doublons' })
        const n = (JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { same?: unknown }).same
        same = new Set(Array.isArray(n) ? n.filter((x): x is number => typeof x === 'number') : [])
      } catch { same = null }
    }
    // Sans IA (ou IA en échec) : la moitié des mots forts en commun au moins ; les autres seront jugées plus tard par l'IA
    fresh.forEach((p, i) => {
      if (same) verdicts[p.key] = same.has(i + 1) ? 'same' : 'diff'
      else if (shared(p.a.title, p.b.title) >= 0.5) verdicts[p.key] = 'same'
    })
    // Le carnet des verdicts ne grossit pas sans fin : seules les tâches encore là gardent le leur
    const ids = new Set(tasks.map((t) => t.id))
    for (const k of Object.keys(verdicts)) if (!k.split('|').every((id) => ids.has(id))) delete verdicts[k]
    await setMeta(META, verdicts)
  }
  return candidatePairs(tasks, now).filter((p) => verdicts[p.key] === 'same').length
}

/** « Pas pareil » : la paire n'est plus proposée. */
export async function rejectDuplicate(a: string, b: string): Promise<void> {
  const verdicts = (await getMeta<Verdicts>(META)) ?? {}
  verdicts[pairKey(a, b)] = 'diff'
  await setMeta(META, verdicts)
}

/**
 * Fusionne : la première notée est gardée et reprend ce que l'autre apporte (projet, niveaux, deadline, détails, tags,
 * relance) ; l'autre est retirée, son titre gardé dans les détails. Un Annuler remet les deux.
 */
export async function mergeDuplicate(keepId: string, dropId: string): Promise<{ title: string; undo: () => Promise<void> } | null> {
  const db = currentDb()
  const [keep, drop] = await Promise.all([db.tasks.get(keepId), db.tasks.get(dropId)])
  if (!keep || !drop || keep.deletedAt || drop.deletedAt) return null
  const log = new UndoLog()
  await log.track(db.tasks, keep.id)
  await log.track(db.tasks, drop.id)
  const merged: Partial<Task> = mergeInto(keep, [drop])
  // Ce que disait l'autre formulation n'est pas perdu
  const said = `Aussi noté : « ${drop.title} »`
  const details = merged.details ?? keep.details ?? ''
  if (!details.includes(drop.title)) merged.details = [details, said].filter(Boolean).join('\n')
  // La date la plus proche l'emporte (la seconde formulation précise souvent le « quand »)
  if (!keep.dueAt && drop.dueAt) merged.dueAt = drop.dueAt
  await db.tasks.update(keep.id, { ...merged, updatedAt: nowIso() })
  await db.tasks.update(drop.id, { deletedAt: nowIso(), updatedAt: nowIso() })
  return { title: keep.title, undo: () => log.undo() }
}
