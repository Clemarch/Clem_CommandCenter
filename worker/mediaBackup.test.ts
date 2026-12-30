import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
import { fakeD1 } from './testkit'
import { CockpitDB } from '../src/db/schema'
import { seed } from '../src/db/seed'
import * as A from '../src/domain/actions'
import { importBackup, markManualBackup } from '../src/lib/backup'
import { cloudBackupNow, fetchCloudBackup } from '../src/bridge/backup'
import { backupStatus, restoreMedia, sendMedia, type MediaState } from '../src/bridge/mediaBackup'

/** Le vrai Worker, avec sa base en mémoire : l'aller-retour complet est joué. */
describe('V0.58 : photos et PDF dans la copie automatique', () => {
  let env: { TOKEN: string; DB: ReturnType<typeof fakeD1> }
  let posts: string[]
  let down = false
  const fresh = async () => {
    const db = new CockpitDB(`media-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    await A.setMeta('installedAt', '2026-12-06T00:00:00.000Z')
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    return db
  }
  const add = async (id: string, size: number, mime = 'image/jpeg', extra = {}) => {
    const bytes = new Uint8Array(size).map((_, i) => i % 251)
    await A.currentDb().attachments.put({ id, blob: new Blob([bytes], { type: mime }), mime, bytes: size, createdAt: '2026-12-20T08:00:00.000Z', ...extra })
    return bytes
  }
  beforeEach(async () => {
    env = { TOKEN: 'k', DB: fakeD1() }
    posts = []
    down = false
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (down) throw new TypeError('Failed to fetch')
      if (init?.method === 'POST') posts.push(url.replace('https://box.example', ''))
      return handle(new Request(url, init), env)
    }))
    await fresh()
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('un nouvel iPhone retrouve la note, sa photo et son PDF à l’identique', async () => {
    const pdf = await add('pdf-1', 3_200_000, 'application/pdf', { name: 'v12.pdf', text: 'Jour 1 : Vanha Rauma' })
    await add('photo-1', 900)
    await add('orphelin', 500)
    await A.saveNote({ title: 'Carnet', body: 'x', attachmentIds: ['pdf-1', 'photo-1'] })
    const courses = (await A.currentDb().lists.where('slug').equals('courses').first())!
    await A.currentDb().listItems.put({ id: 'lait', listId: courses.id, text: 'Lait', done: false, order: 0, createdAt: '2026-12-20T08:00:00.000Z', updatedAt: '2026-12-20T08:00:00.000Z' } as never)
    await cloudBackupNow()
    expect(await sendMedia()).toBe(3)
    expect(posts.filter((p) => p.includes('id=pdf-1'))).toHaveLength(3)
    expect(await sendMedia()).toBe(0)

    // App neuve : ses listes d'office portent d'autres identifiants, et une course y est déjà notée
    const db = await fresh()
    const neuve = (await db.lists.where('slug').equals('courses').first())!
    expect(neuve.id).not.toBe(courses.id)
    await db.listItems.put({ id: 'pain', listId: neuve.id, text: 'Pain', done: false, order: 0, createdAt: '2026-12-23T08:00:00.000Z', updatedAt: '2026-12-23T08:00:00.000Z' } as never)
    const file = await fetchCloudBackup()
    await importBackup(file)
    expect(await restoreMedia(file)).toEqual({ restored: 2, failed: 0 })
    expect((await db.notes.toArray()).map((n) => n.title)).toContain('Carnet')
    expect(await db.lists.where('slug').equals('courses').count()).toBe(1)
    expect((await db.listItems.where('listId').equals(courses.id).toArray()).map((i) => i.text).sort()).toEqual(['Lait', 'Pain'])
    const back = (await db.attachments.get('pdf-1'))!
    expect(back).toMatchObject({ name: 'v12.pdf', text: 'Jour 1 : Vanha Rauma', mime: 'application/pdf' })
    expect(new Uint8Array(await new Response(back.blob).arrayBuffer())).toEqual(pdf)
  })

  it('le rappel ne se tait que si les fichiers sont copiés, et la copie automatique ne l’éteint plus', async () => {
    await add('photo-1', 900)
    await cloudBackupNow()
    expect(await A.getMeta('lastBackupAt')).toBeUndefined()
    const later = Date.now() + 60_000
    await A.setMeta('installedAt', '2026-01-01T00:00:00.000Z')
    expect(await backupStatus(later)).toMatchObject({ safe: false, missing: 1, young: false })
    await sendMedia()
    expect(await backupStatus(later)).toMatchObject({ safe: true, missing: 0 })
    await add('photo-2', 900)
    expect((await backupStatus(later)).safe).toBe(false)
    await markManualBackup(false)
    expect((await backupStatus(later)).safe).toBe(false)
    await markManualBackup(true)
    expect((await backupStatus(later)).safe).toBe(true)
  })

  it('40 Mo par jour au plus, les PDF d’abord, le reste le lendemain ou à la demande', async () => {
    await A.setMeta('cloudMedia', { ids: [], at: '', day: new Date('2026-12-23T10:00:00').toDateString(), sentToday: 39_999_000 } satisfies MediaState)
    await add('photo-1', 900)
    await add('billet', 800, 'application/pdf')
    const now = new Date('2026-12-23T10:00:00')
    await sendMedia({ now })
    expect((await A.getMeta<MediaState>('cloudMedia'))!.ids).toEqual(['billet'])
    await sendMedia({ now: new Date('2026-12-24T10:00:00') })
    expect((await A.getMeta<MediaState>('cloudMedia'))!.ids.sort()).toEqual(['billet', 'photo-1'])
  })

  it('panne réseau : rien n’est cru envoyé, et l’envoi reprend', async () => {
    await add('photo-1', 900)
    down = true
    expect(await sendMedia()).toBe(0)
    expect((await A.getMeta<MediaState>('cloudMedia'))!).toMatchObject({ ids: [], error: expect.any(String) })
    down = false
    expect(await sendMedia()).toBe(1)
    expect((await A.getMeta<MediaState>('cloudMedia'))!.error).toBeUndefined()
  })
})
