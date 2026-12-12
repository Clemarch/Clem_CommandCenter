/**
 * Listes partagées en lecture seule (V0.30), côté app.
 * Le Cockpit envoie au Worker une photo texte de la liste (ni photos, ni documents, ni vocaux) ;
 * le lien public se met à jour tout seul quand la liste change, et se retire d'un geste.
 */
import type { List, ListItem } from '../../db/types'
import { currentDb } from '../actions'
import { getSyncConfig } from '../../bridge/mailbox'
import { nowIso } from '../../lib/ids'
import { sortItems } from './enrich'

export interface ShareSnapshot {
  id?: string
  title: string
  updatedAt: string
  items: Array<Pick<ListItem, 'text' | 'kind' | 'done' | 'summary' | 'url' | 'info'>>
}

export class ShareError extends Error {}

/** Photo de la liste : à faire d'abord (même ordre que l'app), puis les cochés récents. */
export function buildSnapshot(list: List, items: ListItem[]): ShareSnapshot {
  const live = items.filter((i) => !i.deletedAt)
  const open = sortItems(live.filter((i) => !i.done), 'recent')
  const done = live.filter((i) => i.done).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '')).slice(0, 100)
  const updatedAt = [list.updatedAt, ...live.map((i) => i.updatedAt)].sort().at(-1) ?? list.updatedAt
  return {
    ...(list.shareId ? { id: list.shareId } : {}),
    title: list.name,
    updatedAt,
    items: [...open, ...done].map((i) => ({
      // Une note rangée dans la liste n'est pas partagée : seulement son titre (« Note »)
      text: i.text,
      kind: i.kind ?? 'item',
      done: i.done,
      ...(i.summary ? { summary: i.summary } : {}),
      ...(i.url ? { url: i.url } : {}),
      ...(i.info ? { info: i.info } : {}),
    })),
  }
}

/** La liste a-t-elle changé depuis la dernière photo envoyée ? */
export function shareIsStale(list: List, items: ListItem[]): boolean {
  if (!list.shareId) return false
  if (!list.sharedAt) return true
  return [list.updatedAt, ...items.map((i) => i.updatedAt)].some((u) => u > list.sharedAt!)
}

export function shareUrl(base: string, id: string): string {
  return `${base.replace(/\/+$/, '')}/s/${id}`
}

async function workerConfig() {
  const cfg = await getSyncConfig()
  if (!cfg) throw new ShareError('Partage impossible : branche d’abord la boîte aux lettres (Réglages › Synchro)')
  return cfg
}

/** Crée ou met à jour le lien de partage ; renvoie l'adresse publique. */
export async function publishList(listId: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const db = currentDb()
  const list = await db.lists.get(listId)
  if (!list || list.deletedAt) throw new ShareError('Liste introuvable')
  const items = await db.listItems.where('listId').equals(listId).toArray()
  const cfg = await workerConfig()
  const sentAt = nowIso()
  let res: Response
  try {
    res = await fetchImpl(`${cfg.url}/share`, { method: 'POST', headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(buildSnapshot(list, items)) })
  } catch {
    throw new ShareError('Pas de réseau : le partage sera mis à jour plus tard')
  }
  if (!res.ok) throw new ShareError(res.status === 404 ? 'Mets à jour le Worker pour partager des listes' : `Partage refusé (${res.status})`)
  const { id } = (await res.json()) as { id: string }
  // sharedAt seulement (updatedAt inchangé) : envoyer la photo ne compte pas comme un changement de la liste
  await db.lists.update(listId, { shareId: id, sharedAt: sentAt })
  return shareUrl(cfg.url, id)
}

/** Retire le lien : la page publique ne répond plus. */
export async function unpublishList(listId: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const db = currentDb()
  const list = await db.lists.get(listId)
  if (!list?.shareId) return
  const cfg = await workerConfig()
  const res = await fetchImpl(`${cfg.url}/share/${list.shareId}/delete`, { method: 'POST', headers: { Authorization: `Bearer ${cfg.token}` } }).catch(() => null)
  if (!res?.ok) throw new ShareError('Retrait impossible pour l’instant : réessaie avec du réseau')
  await db.lists.update(listId, { shareId: undefined, sharedAt: undefined })
}
