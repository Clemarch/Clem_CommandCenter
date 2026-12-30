import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { groupByDay, mailHead, senderKey, senderName, type MailMsg } from './mail'
import { splitEntries } from '../bridge/mailbox'
import { addListFile, enrichListItem, kindOfFile, sortItems } from './lists/enrich'
import type { ListItem } from '../db/types'

const ASIDE = (id: string, subject: string) => `COCKPIT-MAIL/1\n${JSON.stringify({ id, box: 'Gmail', from: 'Zara <newsletter@zara.com>', subject, date: 'Sat, 12 Dec 2026', snippet: 'Les soldes commencent.' })}`

describe('V0.29 : Courrier (de côté sans IA) et listes riches', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v29-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('V0.31 : anciens dépôts « de côté » ignorés à la relève (l’index reste sur le Worker), e-mails pour Jarvis gardés', () => {
    const parts = splitEntries([{ seq: 1, text: ASIDE('g:1', 'Soldes'), at: '2026-12-12T08:00:00Z' }, { seq: 2, text: 'Jarvis trie cet e-mail\n---\nE-mail reçu (Gmail)\nDe : Léa\nObjet : Dîner\n\nSamedi ?' }])
    expect(parts.plain).toHaveLength(1)
    expect(mailHead(parts.plain[0].text)).toEqual({ from: 'Léa', subject: 'Dîner', box: 'Gmail' })
  })

  it('V0.31 : noms d’expéditeurs et regroupement par jour', () => {
    expect(senderName('"Léa Martin" <lea@ex.fr>')).toBe('Léa Martin')
    expect(senderName('<lea@ex.fr>')).toBe('lea@ex.fr')
    const m = (id: string, at: string) => ({ id, at } as MailMsg)
    const now = new Date(2026, 11, 13, 10)
    const g = groupByDay([m('a', new Date(2026, 11, 13, 9).toISOString()), m('b', new Date(2026, 11, 12, 22).toISOString()), m('c', new Date(2026, 11, 10, 8).toISOString())], now)
    expect(g.map((x) => [x.day, x.messages.map((y) => y.id)])).toEqual([['Aujourd’hui', ['a']], ['Hier', ['b']], [g[2].day, ['c']]])
    expect(g[2].day).toMatch(/10/)
  })

  it('règle en un geste : l’adresse d’une personne, le domaine d’un envoi automatique', () => {
    expect(senderKey('Léa <Lea@Example.fr>')).toBe('lea@example.fr')
    expect(senderKey('Zara <newsletter@zara.com>')).toBe('zara.com')
    expect(senderKey('Amazon <no-reply@mail.amazon.fr>')).toBe('amazon.fr')
  })

  it('liste : un lien est lu puis résumé en fiche (nom, type, résumé, infos) sans écraser ce que tu as écrit', async () => {
    const listId = await A.createList('Recommandations Finlande')
    const url = 'https://maps.app.goo.gl/x'
    const itemId = await A.addListItem(listId, url, { url, kind: 'link' })
    const sent: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit) => {
      sent.push(u)
      if (u.endsWith('/read')) return new Response(JSON.stringify({ url, kind: 'web', title: 'Ravintola Aino · Google Maps', text: 'Ravintola Aino, cuisine finnoise du Nord, Vanha Rauma. Ouvert 10:00–18:00. €.' }), { status: 200 })
      const body = JSON.parse(String(init.body)) as { feature: string; messages: Array<{ content: string }> }
      expect(body.feature).toBe('liste')
      expect(body.messages[0].content).toContain('Recommandations Finlande')
      return new Response(JSON.stringify({ content: JSON.stringify({ title: 'Ravintola Aino', kind: 'place', summary: 'Cuisine finnoise du Nord, petits prix.', hours: '10:00–18:00', price: '€', where: 'Vanha Rauma', author: '' }) }), { status: 200 })
    }))
    expect(await enrichListItem(itemId)).toBe(true)
    const it = (await db.listItems.get(itemId))!
    expect(it).toMatchObject({ text: 'Ravintola Aino', kind: 'place', summary: 'Cuisine finnoise du Nord, petits prix.', url, info: { hours: '10:00–18:00', price: '€', where: 'Vanha Rauma' } })
    expect(sent.map((u) => u.replace('https://box.example', ''))).toEqual(['/read', '/ai/chat'])
  })

  it('liste : photo et note vocale ajoutées comme fichiers, la vocale est transcrite et résumée', async () => {
    const listId = await A.createList('Cadeaux')
    expect(kindOfFile('image/jpeg')).toBe('photo')
    expect(kindOfFile('application/pdf')).toBe('document')
    const voiceId = await addListFile(listId, new Blob(['x'], { type: 'audio/mp4' }))
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      if (u.endsWith('/ai/transcribe')) return new Response(JSON.stringify({ text: 'Pour Léa, le livre de recettes de Ottolenghi' }), { status: 200 })
      return new Response(JSON.stringify({ content: JSON.stringify({ title: 'Livre Ottolenghi pour Léa', kind: 'book', summary: 'Idée cadeau pour Léa.', author: 'Ottolenghi' }) }), { status: 200 })
    }))
    await enrichListItem(voiceId)
    const v = (await db.listItems.get(voiceId))!
    // Le type reste « vocal » (on garde l'enregistrement), le nom générique est remplacé
    expect(v).toMatchObject({ text: 'Livre Ottolenghi pour Léa', kind: 'voice', summary: 'Idée cadeau pour Léa.', info: { author: 'Ottolenghi' } })
    expect((await db.attachments.get(v.attachmentId!))?.mime).toBe('audio/mp4')
  })

  it('tri : récents, par type, A → Z, par lieu', () => {
    const it = (text: string, order: number, kind?: ListItem['kind'], where?: string) => ({ id: text, listId: 'l', text, order, done: false, createdAt: '', updatedAt: '', ...(kind ? { kind } : {}), ...(where ? { info: { where } } : {}) }) as ListItem
    const items = [it('b', 1, 'place', 'Vaasa'), it('a', 3, 'link'), it('c', 2, 'place', 'Oulu')]
    expect(sortItems(items, 'recent').map((x) => x.text)).toEqual(['a', 'c', 'b'])
    expect(sortItems(items, 'alpha').map((x) => x.text)).toEqual(['a', 'b', 'c'])
    expect(sortItems(items, 'kind').map((x) => x.text)).toEqual(['a', 'c', 'b'])
    expect(sortItems(items, 'place').map((x) => x.text)).toEqual(['c', 'b', 'a'])
  })
})
