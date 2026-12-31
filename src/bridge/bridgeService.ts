import { currentDb, captureInbox, completeTask, logThreadSession, addListItem, setItemDone } from '../domain/actions'
import { nowIso } from '../lib/ids'
import { buildExportPacket, parseImportPacket, planImport, selectForExport, type ImportPlan, type OutgoingReminder } from './remindersBridge'

/** Prépare le paquet Cockpit → Rappels, sans rien marquer. */
export async function prepareExport(now = new Date()): Promise<{ text: string; items: OutgoingReminder[]; taskIds: Set<string> }> {
  const db = currentDb()
  const [tasks, lists, listItems] = await Promise.all([db.tasks.toArray(), db.lists.toArray(), db.listItems.toArray()])
  const { silentInReminders } = await import('../domain/bark')
  const silent = await silentInReminders()
  const items = selectForExport({ tasks, lists, listItems, silent, rings: !silent }, now)
  const mirrored = lists.filter((l) => l.mirrorToReminders && !l.deletedAt).map((l) => l.name)
  return { text: buildExportPacket(items, now, mirrored), items, taskIds: new Set(tasks.map((t) => t.id)) }
}

/** Mémorise ce qui a été exporté (après une copie ou un dépôt réussi). */
export async function commitExport(prep: { items: OutgoingReminder[]; taskIds: Set<string> }, now = new Date()): Promise<void> {
  const db = currentDb()
  await db.transaction('rw', db.tasks, db.listItems, db.meta, async () => {
    for (const r of prep.items) {
      const id = r.ccid.replace(/\.r\d+$/, '')
      if (prep.taskIds.has(id)) await db.tasks.update(id, { remindersHash: r.hash })
      else await db.listItems.update(id, { externalId: `ccid:${id}` })
    }
    await db.meta.put({ key: 'lastRemindersExportAt', value: nowIso(now) })
  })
}

/** Prépare le paquet Cockpit → Rappels et mémorise ce qui a été exporté. */
export async function exportForReminders(now = new Date()): Promise<{ text: string; count: number }> {
  const prep = await prepareExport(now)
  await commitExport(prep, now)
  return { text: prep.text, count: prep.items.length }
}

export interface ImportReport extends Omit<ImportPlan, 'captures' | 'newListItems' | 'at'> {
  captured: number
  added: number
}

/** Applique un paquet Rappels → Cockpit (idempotent grâce aux identifiants). */
export async function importFromReminders(text: string): Promise<ImportReport> {
  const db = currentDb()
  const parsed = parseImportPacket(text)
  const [inbox, items, tasks, lists] = await Promise.all([db.inbox.toArray(), db.listItems.toArray(), db.tasks.toArray(), db.lists.toArray()])
  const known = new Set<string>()
  for (const i of inbox) if (i.externalId) known.add(i.externalId)
  for (const i of items) if (i.externalId) known.add(i.externalId)
  const plan = planImport(parsed.items, {
    knownExternalIds: known,
    tasks: new Map(tasks.map((t) => [t.id, t])),
    listItems: new Map(items.map((i) => [i.id, i])),
    listsByReminderName: new Map(lists.filter((l) => !l.deletedAt).map((l) => [l.name.trim(), l.id])),
  })
  for (const c of plan.captures) await captureInbox({ kind: 'text', text: c.text, source: parsed.kind === 'packet' ? 'reminders' : 'clipboard', externalId: c.externalId, ...(c.at ? { createdAt: c.at } : {}) })
  // V1.04 : la case compte le jour où elle a été cochée (l'heure du dépôt), pas le jour où l'app s'ouvre
  const at = (id: string) => (plan.at[id] ? new Date(plan.at[id]) : undefined)
  for (const id of plan.completeTasks) await completeTask(id, at(id), new Date())
  for (const id of plan.sessions) await logThreadSession(id, 'Coché dans Rappels', at(id))
  for (const id of plan.checkItems) await setItemDone(id, true, { at: at(id) })
  for (const n of plan.newListItems) await addListItem(n.listId, n.text, { externalId: n.externalId })
  return { captured: plan.captures.length, added: plan.newListItems.length, completeTasks: plan.completeTasks, sessions: plan.sessions, checkItems: plan.checkItems, skipped: plan.skipped }
}

export function looksLikeCockpitPacket(text: string): boolean {
  return text.trimStart().startsWith('COCKPIT/1 TO_COCKPIT')
}
