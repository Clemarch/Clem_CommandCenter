import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
import { fakeD1 } from './testkit'
import { CockpitDB } from '../src/db/schema'
import { seed } from '../src/db/seed'
import * as A from '../src/domain/actions'
import { importBackup } from '../src/lib/backup'
import { cloudBackupNow, fetchCloudBackup, listCloudBackups } from '../src/bridge/backup'
import type { CopyFailure } from '../src/bridge/backup'

/** Le vrai Worker, avec sa base en mémoire, face à la vraie app : une copie lourde part, revient et se restaure. */
describe('V1.04 : une copie lourde, aller et retour', () => {
  let env: { TOKEN: string; DB: ReturnType<typeof fakeD1> }
  let posts: string[]
  /** Coupures de réseau à venir, avant que l'envoi reprenne. */
  let cuts = 0
  let old = false
  const fresh = async () => {
    const db = new CockpitDB(`copie-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    return db
  }
  /** Du texte qui ne se compresse presque pas : 100 Ko par note. */
  const heavy = (n: number) => Array.from({ length: n }, (_, i) => {
    const bytes = crypto.getRandomValues(new Uint8Array(50_000))
    return { id: `n${i}`, title: `Note ${i}`, body: Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''), tags: [], attachmentIds: [], keywords: [], createdAt: '2026-01-02T08:00:00.000Z', updatedAt: '2026-01-02T08:00:00.000Z' }
  })
  beforeEach(async () => {
    env = { TOKEN: 'k', DB: fakeD1() }
    posts = []
    cuts = 0
    old = false
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace('https://box.example', '')
      if (init?.method === 'POST') { posts.push(path); if (cuts && path.includes('part=1')) { cuts--; throw new TypeError('Failed to fetch') } }
      // Le serveur d'avant : pas de morceaux
      if (old && path.startsWith('/backup/part')) return new Response('Méthode refusée', { status: 405 })
      return handle(new Request(url, init), env)
    }))
    await fresh()
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('plus de 5 Mo : en morceaux, une coupure au milieu reprise, et tout revient à l’identique', async () => {
    const notes = heavy(110)
    await A.currentDb().notes.bulkAdd(notes)
    cuts = 1
    const at = await cloudBackupNow()
    const [copy] = await listCloudBackups()
    expect(copy).toMatchObject({ at, parts: expect.any(Number) })
    expect(copy.size).toBeGreaterThan(5_000_000)
    expect(copy.parts).toBe(Math.ceil(copy.size / 1_400_000))
    // Chaque morceau une fois, plus celui qui a été coupé
    expect(posts).toHaveLength(copy.parts! + 1)

    const db = await fresh()
    await importBackup(await fetchCloudBackup())
    expect(await db.notes.orderBy('id').toArray()).toEqual([...notes].sort((a, b) => a.id.localeCompare(b.id)))
  }, 20_000)

  it('la date choisie revient, pas seulement la dernière', async () => {
    await A.saveNote({ title: 'Lundi', body: 'avant' })
    const monday = await cloudBackupNow()
    await new Promise((ok) => setTimeout(ok, 3))
    await A.saveNote({ title: 'Mardi', body: 'après' })
    await cloudBackupNow()
    const titles = async (at?: string) => ((await fetchCloudBackup(at)).tables.notes as Array<{ title: string }>).map((n) => n.title).sort()
    expect(await titles()).toEqual(['Lundi', 'Mardi'])
    expect(await titles(monday)).toEqual(['Lundi'])
    await expect(fetchCloudBackup('2020-01-01T00:00:00.000Z')).rejects.toThrow('Aucune copie')
  })

  it('un serveur pas encore à jour : la raison est dite, rien n’est cru envoyé', async () => {
    await A.currentDb().notes.bulkAdd(heavy(40))
    old = true
    await expect(cloudBackupNow()).rejects.toThrow('Boîte aux lettres pas encore à jour')
    expect(await A.getMeta('cloudBackupAt')).toBeUndefined()
    expect(await A.getMeta<CopyFailure>('cloudBackupError')).toMatchObject({ why: 'Boîte aux lettres pas encore à jour' })
  }, 20_000)

  it('deux demandes en même temps n’envoient qu’une copie', async () => {
    const [a, b] = await Promise.all([cloudBackupNow(), cloudBackupNow()])
    expect(a).toBe(b)
    expect(posts).toEqual(['/backup'])
  })
})
