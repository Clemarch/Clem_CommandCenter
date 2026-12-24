import { beforeEach, describe, expect, it } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { runPendingJarvisInbox } from '../jarvis/inbox'
import type { Note, Project } from '../../db/types'
import { groupNotes, insertAt, isUnsorted, noteTitle, quickNote, quickNoteBody, setPinned, suggestProject } from './organize'

const note = (over: Partial<Note>): Note => ({ id: Math.random().toString(36), title: '', body: '', tags: [], attachmentIds: [], keywords: [], createdAt: '2026-12-13T08:00:00Z', updatedAt: '2026-12-13T08:00:00Z', ...over })
const project = (name: string, over: Partial<Project> = {}) => ({ id: name, name, status: 'active', order: 0, createdAt: '', updatedAt: '', ...over }) as Project

describe('V0.31 : notes pensées pour remplacer l’app Notes', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`notes-${Math.random()}`)
    A.useDb(db)
    await seed(db)
  })

  it('titre : celui donné, sinon la première ligne sans Markdown', () => {
    expect(noteTitle({ title: 'Idées', body: 'x' })).toBe('Idées')
    expect(noteTitle({ title: '', body: '# Courses de Noël\n- dinde' })).toBe('Courses de Noël')
    expect(noteTitle({ title: '', body: '- [ ] appeler le notaire' })).toBe('appeler le notaire')
    expect(noteTitle({ title: ' ', body: '' })).toBe('Nouvelle note')
    expect(noteTitle({ title: '', body: 'xylophone' })).toBe('xylophone')
    expect(isUnsorted({ projectId: undefined, tags: [] })).toBe(true)
    expect(isUnsorted({ projectId: 'p', tags: [] })).toBe(false)
  })

  it('regroupe comme Notes : épinglées, aujourd’hui, hier, 7 jours, puis par mois', () => {
    const now = new Date(2026, 11, 13, 15)
    const at = (d: number, m = 11) => new Date(2026, m, d, 10).toISOString()
    const s = groupNotes([
      note({ body: 'a', updatedAt: at(13) }),
      note({ body: 'b', updatedAt: at(12) }),
      note({ body: 'c', updatedAt: at(9) }),
      note({ body: 'd', updatedAt: at(2, 9) }),
      note({ body: 'e', updatedAt: at(1), pinned: true }),
    ], now)
    expect(s.map((x) => x.title)).toEqual(['Épinglées', 'Aujourd’hui', 'Hier', '7 derniers jours', 'Octobre'])
    expect(s[0].notes[0].body).toBe('e')
  })

  it('suggère le projet nommé dans la note, sauf ambiguïté', () => {
    const ps = [project('Voyage Thaïlande'), project('Rénovation cuisine'), project('Vieux', { status: 'done' })]
    expect(suggestProject({ title: '', body: 'Réserver le vol pour la Thaïlande' }, ps)?.name).toBe('Voyage Thaïlande')
    expect(suggestProject({ title: 'Devis cuisine', body: '' }, ps)?.name).toBe('Rénovation cuisine')
    expect(suggestProject({ title: '', body: 'rien à voir' }, ps)).toBeUndefined()
    expect(suggestProject({ title: '', body: 'vieux souvenir' }, ps)).toBeUndefined()
  })

  it('dictée insérée au curseur avec les espaces qu’il faut', () => {
    expect(insertAt('Bonjour monde', 7, 'le')).toEqual({ value: 'Bonjour le monde', cursor: 10 })
    expect(insertAt('', 0, 'Salut')).toEqual({ value: 'Salut', cursor: 5 })
    expect(insertAt('Fin.', 4, 'Suite')).toEqual({ value: 'Fin. Suite', cursor: 10 })
  })

  it('consigne « note » : note rapide reconnue, le reste non', () => {
    expect(quickNoteBody('note', 'idée de cadeau')).toBe('idée de cadeau')
    expect(quickNoteBody('Note rapide', ' x ')).toBe('x')
    expect(quickNoteBody('prends une note', 'y')).toBe('y')
    expect(quickNoteBody('note : acheter du pain')).toBe('acheter du pain')
    expect(quickNoteBody('note', '')).toBeNull()
    expect(quickNoteBody('note ça pour la Thaïlande', 'vol')).toBeNull()
    expect(quickNoteBody('ajoute du lait', '')).toBeNull()
  })

  it('l’épingle survit à l’écriture (saveNote ne perd plus les autres champs)', async () => {
    const n = await quickNote('Première ligne\nsuite')
    await setPinned(n.id, true)
    await A.noteOpened(n.id)
    await A.saveNote({ id: n.id, title: '', body: 'Première ligne\nsuite modifiée' })
    const after = await db.notes.get(n.id)
    expect(after?.pinned).toBe(true)
    expect(after?.openCount).toBe(1)
    expect(after?.body).toContain('modifiée')
  })

  it('« Jarvis note : … » du raccourci devient une note, sans IA ni passage par l’Inbox', async () => {
    const id = await A.captureInbox({ kind: 'text', text: 'Jarvis note : penser au cadeau de Léa' })
    const [r] = await runPendingJarvisInbox(id)
    expect(r.ok).toBe(true)
    expect(r.screen?.kind).toBe('note')
    const notes = (await db.notes.toArray()).filter((n) => n.body.includes('cadeau de Léa'))
    expect(notes).toHaveLength(1)
    expect((await db.inbox.get(id))?.status).toBe('triaged')
  })
})

describe('V0.31.1 : pièces jointes d’e-mails rangées dans un projet', () => {
  it('une image devient un document du projet, au nom de l’objet (V0.65)', async () => {
    const db = new CockpitDB(`att-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    const pid = await A.createProject({ name: 'Voyage Lyon' })
    const { vi } = await import('vitest')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ name: 'billet.png', type: 'image/png', data: btoa('PNGDATA') }))))
    const { fileMailAttachment } = await import('../mail')
    const r = await fileMailAttachment({ id: 'm1', subject: 'Vos billets', from: 'SNCF <b@sncf.example>', at: '2026-12-12T08:00:00Z' }, { index: 0, name: 'billet.png', type: 'image/png', size: 7 }, pid)
    const note = await db.notes.get(r.noteId)
    expect(note).toMatchObject({ title: 'Vos billets', body: '', projectId: pid })
    expect(note?.attachmentIds).toHaveLength(1)
    const att = await db.attachments.get(note!.attachmentIds[0])
    expect(att?.mime).toBe('image/png')
    vi.unstubAllGlobals()
  })
})
