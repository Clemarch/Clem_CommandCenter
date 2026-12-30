import { beforeEach, describe, expect, it } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { asksForSite, findSiteForTask, parseSites, withSites } from './site'

let db: CockpitDB
beforeEach(async () => {
  db = new CockpitDB(`site-${Math.random()}`)
  A.useDb(db)
  await seed(db)
  await db.meta.put({ key: 'syncUrl', value: 'https://box.example' })
  await db.meta.put({ key: 'syncToken', value: 'k' })
})

const reply = (content: string, status = 200) => new Response(JSON.stringify({ content }), { status })

describe('trouve-moi le site (V0.16)', () => {
  it('reconnaît la demande', () => {
    expect(asksForSite('trouve-moi le site internet qui va me permettre de réaliser la tâche')).toBe(true)
    expect(asksForSite('donne le lien pour réserver')).toBe(true)
    expect(asksForSite('où réserver ?')).toBe(true)
    expect(asksForSite('reporte à demain')).toBe(false)
  })
  it('lit les adresses : une par domaine, sans citations ni moteurs de recherche', () => {
    const s = parseSites('https://www.booking.com/hotel/vn/x.html | réserver l’hôtel 【1†L2】\n- https://www.google.com/search?q=x\nhttps://booking.com/autre | doublon\n2. https://evisa.gov.vn. | demander le visa en ligne')
    expect(s).toEqual([
      { url: 'https://www.booking.com/hotel/vn/x.html', why: 'réserver l’hôtel' },
      { url: 'https://evisa.gov.vn', why: 'demander le visa en ligne' },
    ])
  })
  it('ajoute les sites aux détails, sans doublon', () => {
    expect(withSites('Code : 1234', [{ url: 'https://a.fr', why: 'réserver' }], true)).toBe('Code : 1234\n\nPour le faire :\n- réserver : https://a.fr')
    expect(withSites('déjà https://a.fr', [{ url: 'https://a.fr', why: '' }], true)).toBe('déjà https://a.fr')
  })
  it('cherche sur le web, ajoute à la tâche, Annuler remet comme avant', async () => {
    const id = await A.createTask({ title: 'Réserver l’hôtel à Río Ica', details: 'pour 2' })
    const sent: Array<{ search?: boolean }> = []
    const f = (async (_u: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return reply('https://www.booking.com/city/vn/rio-ica.html | réserver un hôtel à Río Ica') }) as unknown as typeof fetch
    const r = await findSiteForTask(id, f)
    expect(sent[0].search).toBe(true)
    expect(r.message).toBe('Site ajouté à la tâche : booking.com')
    expect((await db.tasks.get(id))!.details).toBe('pour 2\n\nPour le faire :\n- réserver un hôtel à Río Ica : https://www.booking.com/city/vn/rio-ica.html')
    await r.undo!()
    expect((await db.tasks.get(id))!.details).toBe('pour 2')
  })
  it('recherche web refusée : l’IA propose ce qu’elle connaît, marqué « à vérifier »', async () => {
    const id = await A.createTask({ title: 'Renouveler le passeport' })
    const f = (async (_u: string, init: RequestInit) => (JSON.parse(String(init.body)).search ? reply('', 400) : reply('https://ants.gouv.fr | faire la pré-demande'))) as unknown as typeof fetch
    const r = await findSiteForTask(id, f)
    expect(r.message).toMatch(/ants\.gouv\.fr \(à vérifier\)$/)
    expect((await db.tasks.get(id))!.details).toMatch(/^Pour le faire \(à vérifier\) :/)
  })
})
