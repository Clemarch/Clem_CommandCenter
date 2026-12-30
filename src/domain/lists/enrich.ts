/**
 * Listes riches (V0.29) : ajouter n'importe quoi à une liste (lien, photo, document, note vocale, note écrite)
 * et en tirer une fiche (nom, type, résumé, adresse, horaires, prix…), en un appel léger à l'IA.
 */
import { addListItem, currentDb } from '../actions'
import { nowIso, uid } from '../../lib/ids'
import type { ListItem, ListItemKind } from '../../db/types'
import { aiEndpoint, bumpAiCount } from '../jarvis/run'
import { describeForList, readImage, transcribeAudio } from '../jarvis/ai'
import { pageAsContent, readLink } from '../jarvis/link'
import { pageDescription } from '../jarvis/keepLink'
import { aiBlocked } from '../docLock'
import { attachmentText } from '../jarvis/noteText'

/** Type déduit d'un fichier joint. */
export function kindOfFile(mime: string): ListItemKind {
  if (mime.startsWith('image/')) return 'photo'
  if (mime.startsWith('audio/')) return 'voice'
  if (mime.startsWith('video/')) return 'video'
  return 'document'
}

/** Ajoute un fichier (photo, PDF, mémo vocal…) à une liste ; la fiche est complétée ensuite par `enrichListItem`. */
export async function addListFile(listId: string, blob: Blob, name?: string): Promise<string> {
  const db = currentDb()
  const attachmentId = uid()
  await db.attachments.add({ id: attachmentId, blob, mime: blob.type || 'application/octet-stream', bytes: blob.size, ...(name ? { name } : {}), createdAt: nowIso() })
  const kind = kindOfFile(blob.type)
  const label = name?.replace(/\.[a-z0-9]{2,4}$/i, '') || (kind === 'voice' ? 'Note vocale' : kind === 'photo' ? 'Photo' : 'Document')
  return addListItem(listId, label, { attachmentId, kind })
}

/** Ce que l'IA peut lire de l'élément : la page du lien, l'image, le PDF, la note vocale, ou le texte. */
async function contentOf(it: ListItem): Promise<{ text: string; transcript?: string } | null> {
  const db = currentDb()
  const ep = await aiEndpoint()
  if (!ep) return null
  if (it.attachmentId) {
    const att = await db.attachments.get(it.attachmentId)
    if (att?.mime.startsWith('image/')) { const t = await readImage(ep, att.blob); await bumpAiCount(); return t ? { text: `[Photo]\n${t}` } : null }
    if (att?.mime.startsWith('audio/')) { const t = await transcribeAudio(ep, att.blob); return t ? { text: `[Note vocale]\n${t}`, transcript: t } : null }
    if (att && /pdf/i.test(att.mime)) { if ((await aiBlocked()).files.has(att.id)) return null; const r = await attachmentText(att.id); return r?.text ? { text: `[Document ${r.name}]\n${r.text}` } : null }
  }
  if (it.url) {
    const page = await readLink(ep, it.url)
    return { text: page ? pageAsContent(page) : `[Lien non lu : ${it.url}]` }
  }
  return it.text.length > 3 ? { text: it.text } : null
}

/** Complète la fiche d'un élément (sans écraser ce que tu as écrit toi-même). Renvoie false sans IA. */
export async function enrichListItem(id: string): Promise<boolean> {
  const db = currentDb()
  const it = await db.listItems.get(id)
  if (!it) return false
  const list = await db.lists.get(it.listId)
  const got = await contentOf(it)
  if (!got) return false
  const ep = (await aiEndpoint())!
  const card = await describeForList(ep, got.text, list?.name ?? 'Liste')
  await bumpAiCount()
  // Le nom proposé remplace seulement un nom générique (« Photo », « IMG_1234 », l'adresse du lien)
  const generic = !it.text || it.text === it.url || /^(photo|document|note vocale|img_?\d+|image|scan)/i.test(it.text)
  const notes = it.notes ? undefined : pageDescription(got.text) ?? card.details
  const patch: Partial<ListItem> = {
    ...(notes ? { notes } : {}),
    ...(card.title && generic ? { text: card.title } : {}),
    ...(card.kind && (!it.kind || it.kind === 'item' || (it.kind === 'link' && card.kind !== 'link')) && !it.attachmentId ? { kind: card.kind } : {}),
    ...(card.summary ? { summary: card.summary } : got.transcript ? { summary: got.transcript.slice(0, 600) } : {}),
    ...(Object.keys(card.info).length ? { info: { ...card.info, ...it.info } } : {}),
    updatedAt: nowIso(),
  }
  await db.listItems.update(id, patch)
  return true
}

/** Ordre d'affichage d'une liste (V0.29). */
export type ListSort = 'recent' | 'kind' | 'alpha' | 'place'
export function sortItems(items: ListItem[], by: ListSort): ListItem[] {
  const a = [...items]
  const recent = (x: ListItem, y: ListItem) => y.order - x.order
  if (by === 'alpha') return a.sort((x, y) => x.text.localeCompare(y.text, 'fr'))
  if (by === 'kind') return a.sort((x, y) => (x.kind ?? 'item').localeCompare(y.kind ?? 'item') || recent(x, y))
  if (by === 'place') {
    // Les éléments sans lieu à la fin
    const at = (x: ListItem) => x.info?.where ?? x.info?.address ?? ''
    return a.sort((x, y) => Number(!at(x)) - Number(!at(y)) || at(x).localeCompare(at(y), 'fr') || recent(x, y))
  }
  return a.sort(recent)
}
