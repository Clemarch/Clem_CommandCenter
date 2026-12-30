import { afterEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { addEvent, getDrafts } from './calendar'
import { attachMailFiles, mailRef, stripMailRef } from './mailFiles'

const TEXT = 'De : FlixBus <noreply@bus.example>\nObjet : Votre billet Paris → Lille\n\nDépart le 20 décembre à 8 h.\n[cockpit-mail m42 0:application%2Fpdf:billet.pdf 1:image%2Fgif:logo.gif]'

describe('V0.31.2 : billets des e-mails joints à l’événement et aux tâches', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('lit et retire la ligne technique des pièces jointes', () => {
    expect(mailRef(TEXT)).toEqual({ id: 'm42', files: [
      { index: 0, type: 'application/pdf', name: 'billet.pdf', size: 0 },
      { index: 1, type: 'image/gif', name: 'logo.gif', size: 0 },
    ] })
    expect(stripMailRef(TEXT)).not.toContain('cockpit-mail')
    expect(stripMailRef(TEXT)).toContain('Départ le 20 décembre')
    expect(mailRef('Sans pièce jointe')).toBeNull()
  })

  it('joint le billet aux tâches créées et met son lien privé dans l’événement', async () => {
    const db = new CockpitDB(`mf-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    const old = await A.createTask({ title: 'Ancienne tâche' })
    await new Promise((r) => setTimeout(r, 5))
    const since = new Date().toISOString()
    const task = await A.createTask({ title: 'Imprimer le billet de bus' })
    const { draft } = await addEvent({ title: 'Bus Paris → Lille', start: '2026-12-20T08:00:00+01:00', confirm: true, noAutoTasks: true })
    // Image pour éviter la lecture PDF ; le logo GIF n'est pas un document utile
    const fetchMock = vi.fn(async (_u: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { index: number; publish?: boolean }
      expect(body).toMatchObject({ index: 0, publish: true })
      return new Response(JSON.stringify({ name: 'billet.png', type: 'image/png', data: btoa('PNG'), url: 'https://box.example/f/abc' }))
    })
    vi.stubGlobal('fetch', fetchMock)
    const n = await attachMailFiles(TEXT.replace('application%2Fpdf:billet.pdf', 'image%2Fpng:billet.png'), since)
    expect(n.count).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect((await db.tasks.get(task))?.attachmentIds).toHaveLength(1)
    expect((await db.tasks.get(old))?.attachmentIds ?? []).toHaveLength(0)
    const ev = (await getDrafts()).find((d) => d.id === draft.id)
    expect(ev?.notes).toContain('📎 billet.png : https://box.example/f/abc')
  })

  it('ne fait rien quand Jarvis n’a rien créé', async () => {
    const db = new CockpitDB(`mf-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    expect(await attachMailFiles(TEXT, new Date(Date.now() + 1000).toISOString())).toEqual({ count: 0 })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
