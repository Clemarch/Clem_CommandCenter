import type { Table } from 'dexie'

/** Journal d'annulation générique : on mémorise l'état avant modification, undo() le restaure. */
export class UndoLog {
  private entries: Array<{ table: Table<any, string>; id: string; before: unknown }> = []

  async track(table: Table<any, string>, id: string): Promise<void> {
    if (this.entries.some((e) => e.table === table && e.id === id)) return
    this.entries.push({ table, id, before: await table.get(id) })
  }

  /** Pour un objet créé : undo le supprimera. */
  created(table: Table<any, string>, id: string): void {
    this.entries.push({ table, id, before: undefined })
  }

  async undo(): Promise<void> {
    for (const e of [...this.entries].reverse()) {
      if (e.before === undefined) await e.table.delete(e.id)
      else await e.table.put(e.before)
    }
  }
}

export type Undo = () => Promise<void>
