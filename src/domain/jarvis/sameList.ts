/**
 * V0.98 : une seule liste par nom. Deux partages en attente proposaient chacun de créer la même liste : on en avait deux.
 * Une liste du même nom, dans le même projet ou sans projet, est réutilisée ; les doublons déjà là sont réunis une fois.
 */
import type { List } from '../../db/types'
import { currentDb } from '../actions'
import { UndoLog, type Undo } from '../actions/undo'
import { nowIso } from '../../lib/ids'
import { stripAccents } from '../../lib/text'
import type { Command } from './parse'

type Named = Pick<List, 'id' | 'name' | 'projectId'>
/** Un nom sans lettre ni chiffre (« 🎁 ») se compare tel quel. */
export const listKey = (name: string) => stripAccents(name.toLowerCase()).replace(/[^\p{L}\p{N}]+/gu, ' ').trim() || name.trim()

export function sameList<T extends Named>(lists: T[], name: string, projectId?: string): T | undefined {
  const same = lists.filter((l) => listKey(l.name) === listKey(name))
  return same.find((l) => l.projectId === projectId) ?? same.find((l) => !l.projectId || !projectId)
}

/** « Créer la liste X » quand X existe : la proposition ajoute à X, et le dit avant l'accord. */
export function reuseLists(commands: Command[], lists: Named[]): Command[] {
  let into: string | undefined
  const out = commands.flatMap((c): Command[] => {
    if (c.kind === 'list') {
      into = c.newProject ? undefined : sameList(lists, c.name, c.projectId)?.id
      return into ? [] : [c]
    }
    if (c.kind !== 'listAdd' || !c.newList || c.listId || !into) return [c]
    const { newList: _n, ...rest } = c
    return [{ ...rest, listId: into }]
  })
  return out.length ? out : commands
}

/** Réunit les listes de même nom et de même projet : les éléments rejoignent la plus ancienne, la liste vidée va à la corbeille. */
export async function mergeTwinLists(): Promise<{ names: string[]; undo: Undo }> {
  const db = currentDb()
  const log = new UndoLog()
  const names: string[] = []
  const groups = new Map<string, List[]>()
  for (const l of await db.lists.filter((x) => !x.deletedAt).toArray()) {
    const k = `${listKey(l.name)}|${l.projectId ?? ''}`
    groups.set(k, [...(groups.get(k) ?? []), l])
  }
  for (const twins of groups.values()) {
    // Une liste de départ ou déjà partagée garde sa place et son lien
    const [keep, ...rest] = twins.sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || Number(Boolean(b.shareId)) - Number(Boolean(a.shareId)) || a.createdAt.localeCompare(b.createdAt))
    const gone = rest.filter((l) => !l.builtIn && !l.shareId)
    if (!gone.length) continue
    for (const l of gone) {
      for (const it of await db.listItems.filter((i) => i.listId === l.id).toArray()) {
        await log.track(db.listItems, it.id)
        await db.listItems.update(it.id, { listId: keep.id, updatedAt: nowIso() })
      }
      await log.track(db.lists, l.id)
      await db.lists.update(l.id, { deletedAt: nowIso(), updatedAt: nowIso() })
    }
    names.push(keep.name)
  }
  return { names, undo: () => log.undo() }
}
