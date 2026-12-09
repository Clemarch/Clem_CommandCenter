import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { parseCommand, parseTask, type Ctx } from './parse'
import { detectIntents } from './focused'
import { runJarvis } from './run'
import { setWordRules, DEFAULT_WORD_RULES } from './wordRules'
import { mergeNotes } from './merge'

const NOW = new Date(2026, 11, 9, 10, 0)
const base = { lists: [], listItems: [], projects: [], tasks: [], resolutions: [], rules: [] } as unknown as Ctx
const task = (s: string, ctx: Ctx = base) => parseTask(s, ctx, NOW) as unknown as { title: string; importance?: number; urgency?: number; thread?: boolean; nudgeEveryDays?: number; durationMin?: number; tags: string[] }

describe('V0.24 : mots-règles', () => {
  it('modificateurs par défaut : hyper, méga, assez, pas très', () => {
    expect(task('rappeler la banque méga important')).toMatchObject({ title: 'Rappeler la banque', importance: 3 })
    expect(task('relire le contrat plutôt urgent')).toMatchObject({ title: 'Relire le contrat', urgency: 2 })
  })
  it('« continue », « parfois », « vite fait » deviennent des réglages', () => {
    expect(task('continue de trier mes photos')).toMatchObject({ title: 'Trier mes photos', thread: true })
    expect(task('ranger le garage parfois')).toMatchObject({ title: 'Ranger le garage', thread: true, nudgeEveryDays: 7 })
    expect(task('répondre à Paul vite fait')).toMatchObject({ title: 'Répondre à Paul', durationMin: 15 })
  })
  it('les règles de l’utilisateur priment (nouveau mot, tag)', () => {
    const ctx = { ...base, wordRules: [...DEFAULT_WORD_RULES, { word: 'boulot', effect: 'tag', value: 'travail' }, { word: 'chaud', effect: 'urgency', value: 3 }] } as Ctx
    expect(task('envoyer le devis boulot chaud', ctx)).toMatchObject({ title: 'Envoyer le devis', urgency: 3, tags: ['travail'] })
  })
  it('« renomme le fil, il doit être succinct, clair et efficace » n’est pas un titre', () => {
    expect(detectIntents('renomme le fil. Il doit être succinct clair et efficace', base)).toEqual([])
    expect(detectIntents('renomme en Trier les photos', base)).toEqual([{ kind: 'edit', patch: { title: 'Trier les photos' } }])
  })
  it('« fusionne toutes mes notes sur la Thaïlande » est compris sans IA', () => {
    expect(parseCommand('fusionne toutes mes notes sur la Thaïlande', base, NOW)).toMatchObject({ kind: 'mergeNotes', query: 'Thaïlande' })
    expect(parseCommand('regroupe les notes concernant le déménagement en une seule note', base, NOW)).toMatchObject({ kind: 'mergeNotes', query: 'déménagement' })
  })
})

describe('V0.24 : réunir des notes', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v24-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('toutes les notes d’un thème en une, originales à l’archive, annulable', async () => {
    const a = await A.saveNote({ title: 'Thaïlande : visas', body: 'Visa 60 jours.' })
    const b = await A.saveNote({ title: 'Hôtels Bangkok', body: 'Pour la Thaïlande : Riva Surya.' })
    const c = await A.saveNote({ title: 'Courses', body: 'Lait' })
    const r = await mergeNotes({ query: 'Thaïlande' })
    expect(r.count).toBe(2)
    const merged = await db.notes.get(r.noteId!)
    expect(merged!.body).toContain('## Thaïlande : visas')
    expect(merged!.body).toContain('Riva Surya')
    expect((await db.notes.get(a.id))!.deletedAt).toBeTruthy()
    expect((await db.notes.get(c.id))!.deletedAt).toBeFalsy()
    await r.undo!()
    expect(await db.notes.get(r.noteId!)).toBeUndefined()
    expect((await db.notes.get(b.id))!.deletedAt).toBeFalsy()
  })

  it('par Jarvis, et les règles modifiées sont lues', async () => {
    await A.saveNote({ title: 'Thaïlande : visas', body: 'Visa' })
    await A.saveNote({ title: 'Thaïlande : îles', body: 'Koh Lanta' })
    const r = await runJarvis('assemble toutes les notes sur la Thaïlande', { fallback: 'ask', now: NOW })
    expect(r.ok).toBe(true)
    expect(r.message).toMatch(/2 notes réunies/)
    await setWordRules([{ word: 'zen', effect: 'importance', value: 0 }])
    const t = await runJarvis('crée une tâche lire un livre zen', { fallback: 'task', now: NOW })
    expect(t.ok).toBe(true)
    expect((await db.tasks.toArray()).find((x) => x.title === 'Lire un livre')).toMatchObject({ importance: 0 })
  })
})
