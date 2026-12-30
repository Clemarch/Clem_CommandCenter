import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from '../domain/actions'
import { cloudBackupDue, cloudBackupIfDue, fetchCloudBackup } from './backup'

describe('V0.31 : copie automatique hebdomadaire dans la boîte aux lettres', () => {
  let stored: Uint8Array<ArrayBuffer> | null = null
  beforeEach(async () => {
    const db = new CockpitDB(`backup-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    stored = null
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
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

  it('rien sans boîte aux lettres ; puis une copie gzip par semaine, restaurable', async () => {
    expect(await cloudBackupDue()).toBe(false)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    expect(await cloudBackupDue()).toBe(true)
    await A.saveNote({ title: 'À garder', body: 'précieux' })
    await cloudBackupIfDue()
    expect(stored?.[0]).toBe(0x1f)
    expect(await cloudBackupDue(Date.parse('2026-12-15T08:00:00Z'))).toBe(false)
    expect(await cloudBackupDue(Date.parse('2026-12-20T08:00:00Z'))).toBe(true)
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
})
