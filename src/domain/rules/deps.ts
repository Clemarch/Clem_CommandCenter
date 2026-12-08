/**
 * Sous-tâches et dépendances (V0.22) : règles pures.
 * - une tâche « bloquée » attend une autre tâche pas encore faite : elle ne compte pas dans le focus ni le plan ;
 * - une tâche qui en bloque d'autres gagne en priorité (débloquer passe avant) ;
 * - une tâche découpée laisse la place à ses étapes.
 */
import type { Task } from '../../db/types'

const openTask = (t?: Task) => Boolean(t && !t.deletedAt && (t.status === 'active' || t.status === 'drift'))

export interface DepIndex {
  byId: Map<string, Task>
  /** Qui attend qui : id → tâches qu'elle bloque (ouvertes). */
  blocks: Map<string, Task[]>
  /** id → étapes (sous-tâches) non supprimées. */
  children: Map<string, Task[]>
}

export function depIndex(tasks: Task[]): DepIndex {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const blocks = new Map<string, Task[]>()
  const children = new Map<string, Task[]>()
  for (const t of tasks) {
    if (t.deletedAt) continue
    if (t.parentId) children.set(t.parentId, [...(children.get(t.parentId) ?? []), t])
    if (!openTask(t)) continue
    for (const b of t.blockedBy ?? []) blocks.set(b, [...(blocks.get(b) ?? []), t])
  }
  for (const list of children.values()) list.sort((a, b) => (a.step ?? 0) - (b.step ?? 0))
  return { byId, blocks, children }
}

/** Les tâches pas encore faites que `t` attend. */
export function waitingOn(t: Task, idx: DepIndex): Task[] {
  return (t.blockedBy ?? []).map((id) => idx.byId.get(id)).filter((x): x is Task => openTask(x))
}

export const isBlocked = (t: Task, idx: DepIndex) => waitingOn(t, idx).length > 0

/** Tâche découpée dont il reste des étapes ouvertes : ce sont les étapes qu'on fait. */
export const hasOpenSteps = (t: Task, idx: DepIndex) => (idx.children.get(t.id) ?? []).some((c) => openTask(c))

/** Combien de tâches ouvertes attendent `t` (directement). */
export const blockingCount = (t: Task, idx: DepIndex) => (idx.blocks.get(t.id) ?? []).length

/** Avancement d'une tâche découpée : étapes faites / total. */
export function stepsProgress(t: Task, idx: DepIndex): { done: number; total: number } | null {
  const c = (idx.children.get(t.id) ?? []).filter((x) => !x.deletedAt)
  return c.length ? { done: c.filter((x) => x.status === 'done').length, total: c.length } : null
}

/** À retirer du focus et du plan : bloquée, ou découpée (ses étapes la remplacent). */
export function notActionable(tasks: Task[]): Set<string> {
  const idx = depIndex(tasks)
  return new Set(tasks.filter((t) => isBlocked(t, idx) || hasOpenSteps(t, idx)).map((t) => t.id))
}
