/**
 * V0.76 : une image envoyée par la feuille de partage arrivait en texte seulement. La boîte aux lettres la garde le temps
 * que l'app la relève : elle rejoint la capture, l'IA la voit, et elle suit l'élément rangé.
 */
import { getSyncConfig } from '../../bridge/mailbox'
import type { InboxItem } from '../../db/types'
import { nowIso, uid } from '../../lib/ids'
import { currentDb } from '../actions'

/** Même ligne que dans worker/mailbox.js (handleCapture). */
const KEPT = /\n*^\[image gardée : ([A-Za-z0-9]{24})\]$/m
export const keptImageId = (text?: string): string | undefined => text?.match(KEPT)?.[1]

/** Relève l'image et l'attache. La ligne technique s'en va dans tous les cas : sans l'image, le texte lu suffit. */
export async function fetchSharedImage(item: InboxItem): Promise<InboxItem> {
  const id = keptImageId(item.text)
  if (!id) return item
  const db = currentDb()
  const next: InboxItem = { ...item, text: item.text!.replace(KEPT, '').trimEnd() }
  const cfg = await getSyncConfig()
  try {
    if (!cfg) throw new Error('sans boîte aux lettres')
    const get = async (path: string, method = 'GET') => {
      const r = await fetch(`${cfg.url}${path}`, { method, cache: 'no-store', headers: { Authorization: `Bearer ${cfg.token}` } })
      if (!r.ok) throw new Error(String(r.status))
      return r
    }
    const f = ((await (await get('/inbound')).json()) as Array<{ id: string; type: string; parts: number; text: string }>).find((x) => x.id === id)
    if (!f) throw new Error('déjà relevée')
    const chunks = await Promise.all(Array.from({ length: f.parts }, async (_, i) => Uint8Array.from(atob(await (await get(`/inbound/${id}/${i}`)).text()), (c) => c.charCodeAt(0))))
    const raw = new Blob(chunks, { type: f.type || 'image/jpeg' })
    const small = typeof createImageBitmap === 'function' ? await import('../../lib/image').then((m) => m.compressImage(raw)).catch(() => null) : null
    const attachmentId = uid()
    await db.attachments.add({ id: attachmentId, blob: small?.blob ?? raw, mime: small ? 'image/jpeg' : raw.type, bytes: (small?.blob ?? raw).size, name: 'Partage.jpg', ...(small ? { width: small.width, height: small.height } : {}), createdAt: nowIso() })
    next.attachmentId = attachmentId
    // Un billet ou une facture attend encore Documents, qui la rangera et l'effacera
    const { paperImage } = await import('../intake')
    if (!paperImage(f.text)) await get(`/inbound/${id}/ack`, 'POST').catch(() => null)
  } catch { /* le texte lu suffit */ }
  await db.inbox.update(item.id, { text: next.text, ...(next.attachmentId ? { attachmentId: next.attachmentId } : {}) })
  return next
}
