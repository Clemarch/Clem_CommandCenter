import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { parseCommand, type Ctx } from '../jarvis/parse'
import { execute, runJarvis } from '../jarvis/run'
import { chunks, formatBody, isFormatted, keepsContent, localFormat } from './format'

const ctx: Ctx = {
  lists: [], listItems: [], resolutions: [], tasks: [],
  projects: [{ id: 'P1', name: 'Roadtrip Europe' }],
  notes: [{ id: 'N1', title: 'Japon : infos pratiques' }, { id: 'N2', title: 'Code du portail' }],
}
const p = (t: string, c: Ctx = ctx) => parseCommand(t, c)

describe('Jarvis comprend « mets en forme les notes »', () => {
  it('la phrase dictée ne crée plus de note', () => {
    expect(p('Jarvis mets à jour les notes pour mettre le formatting de façon à ce que ça soit des titres, mettre les mots en gras')).toEqual({ kind: 'formatNotes', all: true })
    expect(p('mets à jour les notes pour mettre des titres et du gras')).toEqual({ kind: 'formatNotes', all: true })
  })
  it('une note, un projet, toutes', () => {
    expect(p('mets en forme la note Japon')).toEqual({ kind: 'formatNotes', noteIds: ['N1'] })
    expect(p('structure les notes du projet Roadtrip Europe')).toEqual({ kind: 'formatNotes', projectId: 'P1' })
    expect(p('mets en forme toutes mes notes')).toEqual({ kind: 'formatNotes', all: true })
    expect(p('rends ma note sur le code du portail plus lisible')).toEqual({ kind: 'formatNotes', noteIds: ['N2'] })
  })
  it('« cette note » : la dernière note touchée', () => {
    const c = { ...ctx, last: { at: '', text: '', type: 'note' as const, id: 'N2', created: true } }
    expect(p('mets en forme cette note', c)).toEqual({ kind: 'formatNotes', noteIds: ['N2'] })
  })
  it('ne détourne pas les vraies notes', () => {
    expect(p('note : penser à mettre à jour le passeport')?.kind).toBe('note')
    expect(p('note : structure du mémoire en 3 parties')?.kind).toBe('note')
    const c = { ...ctx, last: { at: '', text: '', type: 'note' as const, id: 'N2', created: true } }
    expect(p('note : structure du mémoire en 3 parties', c)?.kind).toBe('note')
  })
})

describe('mise en forme locale', () => {
  it('titres, puces, clé : valeur', () => {
    expect(localFormat('HÉBERGEMENT\nHôtel Sakura\n\nTransport :\n• Pass JR\n· Métro\nRéservation : AB123')).toBe('## Hébergement\nHôtel Sakura\n\n## Transport\n- Pass JR\n- Métro\n**Réservation** : AB123')
  })
  it('ne touche pas à ce qui est déjà en markdown ni aux liens', () => {
    const md = '## Déjà\n- a\nhttps://ex.com/a:b'
    expect(localFormat(md)).toBe(md)
    expect(isFormatted('## A\n**b**')).toBe(true)
    expect(isFormatted('texte brut')).toBe(false)
  })
})

describe('garde-fous IA', () => {
  it('refuse une réponse qui perd du contenu', () => {
    expect(keepsContent('Vol AF902 départ 10h25 Narita bagage 23 kg', '## Vol\n- **AF902** départ **10h25**\n- Narita, bagage 23 kg')).toBe(true)
    expect(keepsContent('Vol AF902 départ 10h25 Narita bagage 23 kg', '## Vol\nAF902')).toBe(false)
  })
  it('découpe les longues notes aux paragraphes', () => {
    const body = Array.from({ length: 10 }, (_, i) => `Paragraphe ${i} ${'x'.repeat(900)}`).join('\n\n')
    const cs = chunks(body, 3500)
    expect(cs.length).toBeGreaterThan(2)
    expect(cs.join('\n\n')).toBe(body)
  })
  it('IA : morceau gardé si fidèle, local sinon', async () => {
    const ok = vi.fn(async () => new Response(JSON.stringify({ content: '```markdown\n## Vol\n- **AF902** départ 10h25\n```' })))
    expect(await formatBody('Japon', 'Vol\nAF902 départ 10h25', { url: 'u', token: 't' }, ok as unknown as typeof fetch)).toEqual({ body: '## Vol\n- **AF902** départ 10h25', ai: true })
    const lossy = vi.fn(async () => new Response(JSON.stringify({ content: '## Vol' })))
    expect(await formatBody('Japon', 'Réservation : AB123 chez Sakura', { url: 'u', token: 't' }, lossy as unknown as typeof fetch)).toEqual({ body: '**Réservation** : AB123 chez Sakura', ai: false })
  })
})

describe('exécution', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`fmt-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 7, 10, 0))
  })
  afterEach(() => vi.useRealTimers())

  it('met en forme (hors ligne : local) avec Annuler, sans créer de note', async () => {
    await A.saveNote({ id: 'n1', title: 'Japon', body: 'TRANSPORT\n• Pass JR\nRéservation : AB123' })
    const before = await db.notes.count()
    const r = await runJarvis('mets à jour les notes pour mettre des titres et du gras')
    expect(r.ok).toBe(true)
    expect(await db.notes.count()).toBe(before)
    expect((await db.notes.get('n1'))!.body).toBe('## Transport\n- Pass JR\n**Réservation** : AB123')
    await r.undo!()
    expect((await db.notes.get('n1'))!.body).toBe('TRANSPORT\n• Pass JR\nRéservation : AB123')
  })
  it('en lot, saute les notes déjà mises en forme', async () => {
    await A.saveNote({ id: 'n2', title: 'Déjà', body: '## A\n**b**' })
    const r = await execute({ kind: 'formatNotes', all: true })
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/déjà mises en forme/)
  })
})
