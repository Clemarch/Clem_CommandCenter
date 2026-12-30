import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { execute, getAutonomy, runJarvis, runPendingJarvisInbox } from './run'
import { getJournal } from './journal'
import { busyStore } from '../../lib/busy'

const NOW = new Date(2026, 11, 8, 10, 0)

describe('V0.21 : Jarvis au centre', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`central-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  it('crée un suivi, modifie une note et un projet, relie les objets', async () => {
    const r = await execute({ kind: 'resolution', name: 'Sport', goal: { n: 3, per: 'week' } })
    expect(r.ok).toBe(true)
    expect((await db.resolutions.toArray()).filter((x) => x.name === 'Sport').map((x) => x.goal)).toEqual([{ n: 3, per: 'week' }])

    const pid = await A.createProject({ name: 'Voyage' })
    const note = await A.saveNote({ title: 'Idées', body: '<p>Bali</p>' })
    expect((await execute({ kind: 'noteEdit', noteId: note.id, append: 'Lombok', projectId: pid })).ok).toBe(true)
    const n2 = await db.notes.get(note.id)
    expect(n2?.body).toContain('Lombok')
    expect(n2?.projectId).toBe(pid)

    expect((await execute({ kind: 'projectEdit', projectId: pid, status: 'paused', name: 'Voyage Europe' })).ok).toBe(true)
    expect(await db.projects.get(pid)).toMatchObject({ status: 'paused', name: 'Voyage Europe' })

    const tid = await A.createTask({ title: 'Réserver le bateau' })
    expect((await execute({ kind: 'link', a: { type: 'task', id: tid }, b: { type: 'project', id: pid } })).ok).toBe(true)
    expect((await db.tasks.get(tid))?.projectId).toBe(pid)
    expect((await execute({ kind: 'link', a: { type: 'task', id: tid }, b: { type: 'note', id: note.id } })).ok).toBe(true)
    expect(await db.noteLinks.filter((l) => l.fromId === note.id && l.toId === tid).count()).toBe(1)
  })

  it('une question de Jarvis part dans la conversation avec ses réponses', async () => {
    const r = await execute({ kind: 'ask', question: 'Quel projet ?', options: ['Voyage', 'Maison'] })
    expect(r.clarify).toEqual({ question: 'Quel projet ?', options: ['Voyage', 'Maison'] })
  })

  it('autonomie équilibrée par défaut, réglable', async () => {
    expect(await getAutonomy()).toBe('balanced')
    await A.setMeta('jarvisAutonomy', 'auto')
    expect(await getAutonomy()).toBe('auto')
  })

  it('le Raccourci passe par Jarvis et apparaît dans sa conversation', async () => {
    await A.captureInbox({ kind: 'text', text: 'Jarvis ajoute du pain aux courses', source: 'reminders' })
    const [r] = await runPendingJarvisInbox()
    expect(r.ok).toBe(true)
    const j = await getJournal()
    expect(j.at(-1)).toMatchObject({ said: 'ajoute du pain aux courses', source: 'shortcut', ok: true })
    expect((await db.inbox.toArray())[0].status).toBe('triaged')
  })

  it('« contrôle des données » : bilan dans la conversation, avec les choix', async () => {
    await A.createProject({ name: 'Voyage' })
    await A.createTask({ title: 'Sans projet' })
    const r = await runJarvis('Jarvis, contrôle des données', { now: NOW })
    expect(r.ok).toBe(true)
    expect(r.message).toMatch(/sans projet/)
    expect(r.message).toMatch(/Santé des données/)
    const last = (await getJournal()).at(-1)!
    expect(last.source).toBe('check')
    expect(last.clarify?.options).toContain('Corriger avec l’IA')
    expect((await A.getMeta<{ findings: unknown[] }>('dataCheck'))?.findings.length).toBeGreaterThan(0)
    // L'indicateur « Jarvis travaille » est retombé
    expect(busyStore.get()).toEqual([])
  })
})
