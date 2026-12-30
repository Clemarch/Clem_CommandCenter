import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { buildSnapshot, publishList, shareIsStale, unpublishList, ShareError } from './share'

describe('V0.30 : listes partagées en lecture seule', () => {
  let db: CockpitDB
  let listId: string
  beforeEach(async () => {
    db = new CockpitDB(`share-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    listId = await A.createList('Cadeaux')
    await A.addListItem(listId, 'Un livre', { kind: 'book', summary: 'Roman de 2026' })
    const done = await A.addListItem(listId, 'Écharpe')
    await A.toggleListItem(done)
    const gone = await A.addListItem(listId, 'Supprimé')
    await A.deleteListItem(gone)
  })

  it('photo de la liste : à faire puis cochés, sans les supprimés ni les pièces jointes', async () => {
    const list = (await db.lists.get(listId))!
    const snap = buildSnapshot(list, await db.listItems.where('listId').equals(listId).toArray())
    expect(snap.title).toBe('Cadeaux')
    expect(snap.items.map((i) => [i.text, i.done])).toEqual([['Un livre', false], ['Écharpe', true]])
    expect(snap.items[0]).toEqual({ text: 'Un livre', kind: 'book', done: false, summary: 'Roman de 2026' })
    expect(snap.id).toBeUndefined()
  })

  it('sans boîte aux lettres : message clair', async () => {
    await expect(publishList(listId)).rejects.toBeInstanceOf(ShareError)
  })

  it('publie, garde le lien, se sait à jour puis en retard, et se retire', async () => {
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    const calls: Array<{ url: string; body?: string }> = []
    const fake = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body as string | undefined })
      return new Response(url.endsWith('/delete') ? '{"ok":true}' : '{"id":"AbCdEfGhIjKlMnOpQrStUvWx"}', { status: 200 })
    }) as unknown as typeof fetch
    expect(await publishList(listId, fake)).toBe('https://box.example/s/AbCdEfGhIjKlMnOpQrStUvWx')
    let list = (await db.lists.get(listId))!
    const items = () => db.listItems.where('listId').equals(listId).toArray()
    expect(list.shareId).toBe('AbCdEfGhIjKlMnOpQrStUvWx')
    expect(shareIsStale(list, await items())).toBe(false)

    await new Promise((r) => setTimeout(r, 5))
    await A.addListItem(listId, 'Des gants')
    expect(shareIsStale(list, await items())).toBe(true)
    await publishList(listId, fake)
    expect(JSON.parse(calls[1].body!).id).toBe('AbCdEfGhIjKlMnOpQrStUvWx')

    await unpublishList(listId, fake)
    expect(calls[2].url).toBe('https://box.example/share/AbCdEfGhIjKlMnOpQrStUvWx/delete')
    list = (await db.lists.get(listId))!
    expect(list.shareId).toBeUndefined()
    expect(shareIsStale(list, await items())).toBe(false)
  })
})
