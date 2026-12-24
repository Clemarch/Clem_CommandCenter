import type { Table } from 'dexie'

/** Journal d'annulation générique : on mémorise l'état avant modification, undo() le restaure. */
export class UndoLog {
  private entries: Array<{ table: Table<any, string>; id: string; before: unknown }> = []

  /**
   * Enregistreur global (V0.18) : pendant une commande Jarvis, chaque état « avant » est aussi copié ici,
   * pour pouvoir annuler plus tard depuis l'historique, même après avoir fermé l'app.
   */
  static recorder: Snapshot[] | null = null

  async track(table: Table<any, string>, id: string): Promise<void> {
    if (this.entries.some((e) => e.table === table && e.id === id)) return
    const before = await table.get(id)
    this.entries.push({ table, id, before })
    record(table.name, id, before)
  }

  /** Pour un objet créé : undo le supprimera. */
  created(table: Table<any, string>, id: string): void {
    this.entries.push({ table, id, before: undefined })
    record(table.name, id, undefined)
  }

  async undo(): Promise<void> {
    for (const e of [...this.entries].reverse()) {
      if (e.before === undefined) await e.table.delete(e.id)
      else await e.table.put(e.before)
    }
  }
}

export type Undo = () => Promise<void>

/** État d'un objet avant une commande : `before` absent = il n'existait pas (l'annuler le supprime). */
export interface Snapshot {
  table: string
  id: string
  before?: unknown
  /** État juste après la commande (V0.19) : l'annulation ne défait que les champs encore identiques. */
  after?: unknown
  /** Pièce jointe (blob) : non copiable, l'annulation différée est refusée. */
  unsafe?: boolean
  /** V0.23 : action du lot qui l'a créé (pour n'annuler qu'elle). */
  part?: number
}

/**
 * V0.68 : une modification du Calendrier se défait par l'opération inverse (le script a pu passer entre-temps) : c'est
 * elle qui est gardée, pour que « Annuler » marche encore plus tard dans la discussion.
 */
export function recordCalendar(id: string, inverse: unknown): void {
  UndoLog.recorder?.push({ table: 'calendar', id: `${id}#${UndoLog.recorder.length}`, before: JSON.parse(JSON.stringify(inverse)) })
}

function record(table: string, id: string, before: unknown) {
  const r = UndoLog.recorder
  if (!r || r.some((x) => x.table === table && x.id === id)) return
  if (table === 'attachments') { r.push({ table, id, unsafe: true }); return }
  r.push(before === undefined ? { table, id } : { table, id, before: JSON.parse(JSON.stringify(before)) })
}
