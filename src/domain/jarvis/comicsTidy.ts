/**
 * V0.98 : les BD déjà rangées sans « BD : » ni auteurs (proposition préparée avant la V0.94, élément ajouté à la main) sont
 * complétées en tâche de fond, avec Annuler. Une sélection sans titres reçoit dans sa description ceux que le web donne.
 * Chaque élément n'est traité qu'une fois : ce que tu annules ou renommes ensuite n'est plus touché.
 */
import type { ListItem } from '../../db/types'
import { nowIso } from '../../lib/ids'
import { currentDb, getMeta, setMeta } from '../actions'
import { UndoLog } from '../actions/undo'
import { TO_FILL } from './ai'
import { bareTitle, findComics, findRoundup, isComic, isComicRoundup, lacksAuthor, named, roundupQuery } from './comics'
import { aiEndpoint, bumpAiCount, type JarvisResult } from './run'

const DONE = 'comicsDone'
/** Par passage : le reste attend l'ouverture suivante. */
const BATCH = 6
let running = false

export async function tidyComics(fetchImpl: typeof fetch = fetch): Promise<JarvisResult | null> {
  if (running) return null
  running = true
  try { return await tidy(fetchImpl) } finally { running = false }
}

async function tidy(fetchImpl: typeof fetch): Promise<JarvisResult | null> {
  const db = currentDb()
  const done = new Set((await getMeta<string[]>(DONE)) ?? [])
  const lists = new Set((await db.lists.filter((l) => !l.deletedAt).toArray()).map((l) => l.id))
  const open = await db.listItems.filter((i) => !i.deletedAt && !i.done && !done.has(i.id) && lists.has(i.listId)).toArray()
  const comics = open.filter((i) => isComic(i.text, i) && (lacksAuthor(i.text, i.info?.author) || !/^BD : /.test(i.text))).slice(0, BATCH)
  const roundup = open.find((i) => isComicRoundup(i.text, i))
  if (!comics.length && !roundup) return null
  const ep = await aiEndpoint()
  if (!ep) return null
  const log = new UndoLog()
  const changed: string[] = []
  const change = async (i: ListItem, patch: Partial<ListItem>) => {
    // Corrigé ou supprimé pendant la recherche : ta version reste
    const now = await db.listItems.get(i.id)
    if (!now || now.deletedAt || now.text !== i.text || now.notes !== i.notes) return
    await log.track(db.listItems, i.id)
    await db.listItems.update(i.id, { ...patch, updatedAt: nowIso() })
    changed.push(patch.text ?? i.text)
  }
  const seen: string[] = []
  if (comics.length) {
    const asked = [...new Set(comics.filter((i) => lacksAuthor(i.text, i.info?.author)).map((i) => bareTitle(i.text)))]
    const found = asked.length ? await findComics(ep, asked, fetchImpl) : new Map()
    if (found) {
      if (asked.length) await bumpAiCount()
      for (const i of comics) {
        const n = named(i.text, i.info?.author, found)
        if (n.text !== i.text) await change(i, { text: n.text, kind: 'book', ...(n.author ? { info: { ...i.info, author: n.author } } : {}) })
        seen.push(i.id)
      }
    }
  }
  if (roundup) {
    const r = await findRoundup(ep, roundupQuery(roundup.text, roundup), fetchImpl)
    if (r !== null) {
      await bumpAiCount()
      const kept = (roundup.notes ?? '').split('\n').filter((l) => !TO_FILL.test(l)).join('\n').trim()
      const notes = [kept, r ? `Titres trouvés sur le web, à vérifier (${r.url}) :\n${r.titles.map((t) => `- ${t}`).join('\n')}` : ''].filter(Boolean).join('\n\n')
      if (notes !== (roundup.notes ?? '')) await change(roundup, { notes })
      seen.push(roundup.id)
    }
  }
  if (seen.length) await setMeta(DONE, [...done, ...seen])
  if (!changed.length) return null
  return { ok: true, message: `${changed.length === 1 ? 'BD complétée' : `${changed.length} BD complétées`} : ${changed.map((t) => `« ${t} »`).join(', ')}`, undo: () => log.undo() }
}
