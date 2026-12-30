import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { enrichListItem } from '../lists/enrich'
import { resetGraphCache } from '../network'
import { runPendingJarvisInbox } from './inbox'
import { keepLink, pageDescription } from './keepLink'
import type { Command } from './parse'

const REEL = 'https://www.instagram.com/p/Dcolor1/'
const RECAP = '# Deux livres de coloriage\nEn bref : deux albums à offrir.\n## À retenir\n- Colorier les Alpes : 40 planches\n- Colorier la mer : papier cartonné\n## Pratique\n**Prix** : 14 €'
const PAGE = `[Publication Instagram : ${REEL}]\nTitre : Publication de @atelier.test\nRécap :\n${RECAP}\nFin du récap.\nLégende recopiée.`
const FULL = 'En bref : deux albums à offrir.\nÀ retenir :\n- Colorier les Alpes : 40 planches\n- Colorier la mer : papier cartonné\nPratique :\nPrix : 14 €'
type Rich = Extract<Command, { kind: 'listAdd' }>
const add = (items: string[], rich?: Rich['rich']): Command => ({ kind: 'listAdd', listId: 'l', items, ...(rich ? { rich } : {}) })

describe('V0.82 : la description complète sur l’élément', () => {
  it('le récap entier, lisible sans mise en forme ; un long article n’est pas recopié', () => {
    expect(pageDescription(PAGE)).toBe(FULL)
    expect(pageDescription(`Pour Zoé\n${PAGE}`)).toBe(FULL)
    expect(pageDescription(`[Page web : https://x.fr]\nTitre : A\n${'long '.repeat(400)}`)).toBeUndefined()
    expect(pageDescription('Du texte')).toBeUndefined()
  })
  it('un élément la reçoit ; pas deux éléments, ni quand une note est gardée ou une description déjà écrite', () => {
    const src = { url: REEL, contenu: PAGE }
    const notes = (c: Command[]) => (c[0] as Rich).rich?.map((r) => r.notes)
    expect(notes(keepLink([add(['Coloriages'])], src))).toEqual([FULL])
    expect(notes(keepLink([add(['Japon', 'Italie'])], src))).toEqual([undefined, undefined])
    expect(notes(keepLink([add(['Coloriages'], [{ notes: 'Pour Zoé' }])], src))).toEqual(['Pour Zoé'])
    expect(notes(keepLink([add(['Coloriages']), { kind: 'note', title: 'Astuces', body: 'x', tags: [] } as Command], src))).toEqual([undefined])
    // La note entière du lien (« @contenu ») entre dans l'élément sans l'en-tête technique
    expect(notes(keepLink([add(['Coloriages']), { kind: 'note', title: 'Coloriages', body: PAGE, tags: [] } as Command], src))).toEqual([FULL])
  })
  describe('dans l’app', () => {
    let db: CockpitDB
    let answer: (body: string) => unknown
    beforeEach(async () => {
      db = new CockpitDB(`v82-${Math.random()}`)
      A.useDb(db)
      await seed(db)
      resetGraphCache()
      await A.setMeta('syncUrl', 'https://box.example')
      await A.setMeta('syncToken', 'k')
      vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
        if (String(url).endsWith('/read')) return new Response(JSON.stringify({ url: REEL, kind: 'instagram', media: 'post', title: 'Publication de @atelier.test', text: 'Légende recopiée.', recap: RECAP }))
        if (String(url).endsWith('/ai/chat')) return new Response(JSON.stringify({ content: JSON.stringify(answer(String(init.body))) }))
        return new Response('', { status: 404 })
      }))
    })
    afterEach(() => vi.unstubAllGlobals())
    it('un Reel partagé : pas de note, tout est dans la description', async () => {
      const list = await A.createList('Cadeaux Zoé')
      const n = await db.notes.count()
      answer = (body) => ({ confidence: 0.95, say: 'Rangé.', actions: [{ type: 'listAdd', list: body.match(/(L\d+)[^\\]{0,8}Cadeaux Zoé/)?.[1], items: [{ text: 'Livres de coloriage', kind: 'product' }] }] })
      await runPendingJarvisInbox(await A.captureInbox({ kind: 'text', text: `Jarvis cadeau pour Zoé\n---\n${PAGE}`, source: 'reminders' }))
      expect((await db.inbox.toArray()).map((i) => i.status)).toEqual(['triaged'])
      expect((await db.listItems.where('listId').equals(list).toArray())[0]).toMatchObject({ text: 'Livres de coloriage', url: REEL, notes: FULL })
      expect(await db.notes.count()).toBe(n)
    })
    it('un lien ajouté dans la liste se décrit seul, sans remplacer ce que tu as écrit', async () => {
      const list = await A.createList('Cadeaux')
      answer = () => ({ title: 'Coloriages', kind: 'product', summary: 'Deux albums.' })
      const a = await A.addListItem(list, REEL, { url: REEL, kind: 'link' })
      const b = await A.addListItem(list, REEL, { url: REEL, notes: 'À moi' })
      await enrichListItem(a)
      await enrichListItem(b)
      expect(await db.listItems.get(a)).toMatchObject({ text: 'Coloriages', summary: 'Deux albums.', notes: FULL })
      expect((await db.listItems.get(b))!.notes).toBe('À moi')
    })
  })
})
