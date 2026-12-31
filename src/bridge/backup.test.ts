import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from '../domain/actions'
import { importBackup } from '../lib/backup'
import { cloudBackupDue, cloudBackupIfDue, cloudBackupNow, fetchCloudBackup, type CopyFailure } from './backup'
import { backupStatus } from './mediaBackup'

describe('copie automatique dans la boîte aux lettres, chaque jour depuis la V1.04', () => {
  let stored: Uint8Array<ArrayBuffer> | null = null
  let status = 200
  beforeEach(async () => {
    const db = new CockpitDB(`backup-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    stored = null
    status = 200
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (!status) throw new TypeError('Failed to fetch')
      if (status !== 200) return new Response('non', { status })
      if (url.endsWith('/backup') && init?.method === 'POST') {
        stored = new Uint8Array(await new Response(init.body as Blob).arrayBuffer())
        return new Response(JSON.stringify({ at: '2026-12-13T08:00:00.000Z' }))
      }
      if (url.endsWith('/backup')) return new Response(JSON.stringify(stored ? [{ at: '2026-12-13T08:00:00.000Z', size: 1 }] : []))
      if (url.endsWith('/backup/latest')) return stored ? new Response(stored) : new Response('Aucune', { status: 404 })
      return new Response('?', { status: 404 })
    }))
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('rien sans boîte aux lettres ; puis une copie gzip par jour, restaurable', async () => {
    expect(await cloudBackupDue()).toBe(false)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    expect(await cloudBackupDue()).toBe(true)
    await A.saveNote({ title: 'À garder', body: 'précieux' })
    await cloudBackupIfDue()
    expect(stored?.[0]).toBe(0x1f)
    expect(await cloudBackupDue(Date.parse('2026-12-13T09:00:00Z'))).toBe(false)
    expect(await cloudBackupDue(Date.parse('2026-12-14T08:00:00Z'))).toBe(true)
    const file = await fetchCloudBackup()
    expect(file.format).toBe('cockpit-backup')
    expect((file.tables.notes as Array<{ title: string }>).some((n) => n.title === 'À garder')).toBe(true)
  })

  it('V0.58 : une app neuve ne remplace pas la bonne copie par la sienne, vide', async () => {
    const link = async (installedAt: string) => { await A.setMeta('syncUrl', 'https://box.example'); await A.setMeta('syncToken', 'k'); await A.setMeta('installedAt', installedAt) }
    await link(new Date().toISOString())
    await A.saveNote({ title: 'À garder', body: 'précieux' })
    await cloudBackupIfDue()
    const good = stored
    const db = new CockpitDB(`backup-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    await link(new Date().toISOString())
    await cloudBackupIfDue()
    expect(stored).toBe(good)
    await A.setMeta('installedAt', '2026-01-01T00:00:00.000Z')
    await cloudBackupIfDue()
    expect(stored).not.toBe(good)
  })

  const linked = async () => { await A.setMeta('syncUrl', 'https://box.example'); await A.setMeta('syncToken', 'k'); await A.setMeta('installedAt', '2026-01-01T00:00:00.000Z') }
  const failure = () => A.getMeta<CopyFailure>('cloudBackupError')

  it('V1.04 : un échec est gardé, réessayé après une demi-heure, puis oublié dès qu’une copie part', async () => {
    await linked()
    status = 500
    await cloudBackupIfDue()
    const first = (await failure())!
    expect(first).toMatchObject({ why: 'Boîte aux lettres : erreur 500' })
    expect(Date.parse(first.at) - Date.parse(first.since)).toBeLessThan(5000)
    const at = Date.parse(first.at)
    expect(await cloudBackupDue(at + 29 * 60_000)).toBe(false)
    expect(await cloudBackupDue(at + 31 * 60_000)).toBe(true)
    expect(await backupStatus(at + 60_000)).toMatchObject({ failing: { why: first.why, days: 0 }, late: false })
    await expect(cloudBackupNow()).rejects.toThrow('erreur 500')
    expect((await failure())!.since).toBe(first.since)
    // Trois jours sans copie : l'accueil le dira
    expect(await backupStatus(at + 3 * 864e5)).toMatchObject({ failing: { days: 3 }, late: true })
    status = 200
    await cloudBackupNow()
    expect(await failure()).toBeUndefined()
    expect(await backupStatus()).toMatchObject({ late: false })
    expect((await backupStatus()).failing).toBeUndefined()
    // Partie avec la trace du raté, la copie ne la rend pas à un autre iPhone
    const copy = await fetchCloudBackup()
    expect(copy.tables.meta).toContainEqual(expect.objectContaining({ key: 'cloudBackupError' }))
    A.useDb(new CockpitDB(`backup-${Math.random()}`))
    await importBackup(copy)
    expect(await failure()).toBeUndefined()
  })

  it('V1.04 : app fermée pendant l’envoi : une trace reste, et la copie repart à la prochaine ouverture', async () => {
    await linked()
    const now = new Date().toISOString()
    await A.setMeta('cloudBackupError', { at: now, since: now, why: 'L’envoi a été interrompu', cut: true } satisfies CopyFailure)
    // L'envoi est peut-être encore en cours : rien d'alarmant tout de suite
    expect((await backupStatus()).failing).toBeUndefined()
    expect((await backupStatus(Date.now() + 11 * 60_000)).failing).toEqual({ why: 'L’envoi a été interrompu', days: 0 })
    expect(await cloudBackupDue()).toBe(true)
    await cloudBackupIfDue()
    expect(await failure()).toBeUndefined()
    expect(stored?.[0]).toBe(0x1f)
  })

  it('V1.04 : la copie contient les rendez-vous passés : l’ancien réglage peut partir', async () => {
    await linked()
    await A.setMeta('calPast', [{ id: 'd', title: 'Dentiste', start: '2026-11-20T10:00:00.000Z', end: '2026-11-20T10:30:00.000Z' }])
    await cloudBackupNow()
    expect(await A.getMeta('calPast')).toHaveLength(1)
    await A.currentDb().past.add({ key: 'd@2026-11-20T10:00', id: 'd', title: 'Dentiste', start: '2026-11-20T10:00:00.000Z', end: '2026-11-20T10:30:00.000Z' })
    await cloudBackupNow()
    expect(await A.getMeta('calPast')).toBeUndefined()
    expect((await fetchCloudBackup()).tables.past).toHaveLength(1)
  })
})
