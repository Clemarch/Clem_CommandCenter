import { describe, expect, it } from 'vitest'
import { parseCommand, type Ctx } from './jarvis/parse'
import { buildContext, parseAiReply, sanitizePlan } from './jarvis/ai'

// V0.47.2 : un fil continu « rappelle-moi tous les jours » relance chaque jour, pas au bout de 7 jours
const now = new Date('2026-12-21T10:00:00')
const ctx: Ctx = { lists: [], listItems: [], resolutions: [], projects: [], tasks: [] }

describe('fil continu : la fréquence dite devient la relance', () => {
  it('sans IA : « fil continu trier les photos, rappelle-moi tous les jours »', () => {
    expect(parseCommand('fil continu trier les photos, rappelle-moi tous les jours', ctx, now)).toMatchObject({ kind: 'task', thread: true, nudgeEveryDays: 1, title: 'Trier les photos' })
  })
  it('sans IA : « tâche continue ranger le garage tous les 3 jours »', () => {
    expect(parseCommand('il faut ranger le garage en continu tous les 3 jours', ctx, now)).toMatchObject({ kind: 'task', thread: true, nudgeEveryDays: 3 })
  })
  it('avec IA : le champ nudgeEveryDays est lu', () => {
    const { refs } = buildContext(ctx)
    const plan = parseAiReply(JSON.stringify({ confidence: 0.9, actions: [{ type: 'task', title: 'Avancer le mémoire', thread: true, nudgeEveryDays: 1 }] }), refs, now, ctx)
    expect(plan.commands[0]).toMatchObject({ thread: true, nudgeEveryDays: 1 })
    expect(plan.summary).toContain('relance chaque jour')
  })
  it('avec IA qui oublie la fréquence : la consigne la rétablit', () => {
    const { refs } = buildContext(ctx)
    const plan = parseAiReply(JSON.stringify({ confidence: 0.9, actions: [{ type: 'task', title: 'Avancer le mémoire', thread: true }] }), refs, now, ctx)
    const fixed = sanitizePlan(plan, 'crée un fil continu avancer le mémoire, rappelle-moi tous les jours', ctx)
    expect(fixed.commands[0]).toMatchObject({ thread: true, nudgeEveryDays: 1 })
    // Sans fréquence dite : rien d'inventé (7 jours par défaut à la création)
    expect(sanitizePlan(plan, 'crée un fil continu avancer le mémoire', ctx).commands[0]).not.toHaveProperty('nudgeEveryDays')
  })
})
