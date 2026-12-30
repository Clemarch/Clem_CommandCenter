import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import type { Task } from '../db/types'
import { askAi, tierOf } from './jarvis/ai'
import { isEmptyJarvis } from './jarvis/inbox'
import { autoTitleNote, localTitle, needsTitle } from './notes/autoTitle'
import { candidatePairs, checkLikelyDuplicates, likelyDuplicates, mergeDuplicate, rejectDuplicate } from './likelyDupes'

const NOW = new Date(2026, 11, 19, 10, 0)
const at = (h: number, m = 0) => new Date(2026, 11, 19, h, m).toISOString()
const task = (p: Partial<Task>): Task => ({ id: Math.random().toString(36).slice(2), kind: 'task', title: 'x', status: 'active', importance: 1, importanceSource: 'rule', urgency: 1, urgencySource: 'rule', snoozeCount: 0, tags: [], createdAt: at(9), updatedAt: at(9), ...p })
const ep = { url: 'https://box', token: 't' }
const answer = (content: unknown) => vi.fn(async (_u: string, _i: RequestInit) => new Response(JSON.stringify({ content: typeof content === 'string' ? content : JSON.stringify(content) })))

describe('V0.45 : dictée vide « Jarvis, »', () => {
  it('reconnaît une capture sans rien derrière le mot', () => {
    for (const t of ['Jarvis,', 'Jarvis', ' jarvis. ', 'Dis Jarvis !', 'Jarvis, merci']) expect(isEmptyJarvis({ text: t }), t).toBe(true)
    for (const t of ['Jarvis, euh', 'Jarvis appelle maman', 'Courses', 'Jarvis, 3']) expect(isEmptyJarvis({ text: t }), t).toBe(false)
    expect(isEmptyJarvis({ text: 'Jarvis,', url: 'https://x.fr' })).toBe(false)
    expect(isEmptyJarvis({ text: 'Jarvis,', attachmentId: 'a' })).toBe(false)
  })
})

describe('V0.45 : moins de Sonnet', () => {
  it('un contenu joint, même long, reste à Haiku ; un itinéraire va à Sonnet', () => {
    expect(tierOf('range ça', 'x'.repeat(12000))).toBe('fast')
    expect(tierOf('', 'Itinéraire : Jour 1 : Helsinki')).toBe('heavy')
    expect(tierOf('a'.repeat(350))).toBe('fast')
    expect(tierOf('a'.repeat(401))).toBe('heavy')
  })
  it('pas de second avis Sonnet sur un contenu joint, même si Haiku ne trouve rien', async () => {
    const tiers: string[] = []
    const f = vi.fn(async (_u: string, init: RequestInit) => {
      const b = JSON.parse(String(init.body)) as { tier: string; feature: string }
      tiers.push(`${b.tier}:${b.feature}`)
      return new Response(JSON.stringify({ content: JSON.stringify({ actions: [], confidence: 0.3 }) }))
    })
    const ctx = { lists: [], listItems: [], resolutions: [], projects: [], tasks: [] }
    await askAi(ep, '', ctx, NOW, f as unknown as typeof fetch, 'Votre colis a été expédié. Merci de votre commande.', undefined, 'mail-jarvis')
    expect(tiers).toEqual(['fast:mail-jarvis'])
    tiers.length = 0
    // Une consigne tapée sans contenu garde son second avis
    await askAi(ep, 'truc flou', ctx, NOW, f as unknown as typeof fetch)
    expect(tiers).toEqual(['fast:commande', 'heavy:commande'])
  })
})

describe('V0.45 : titre automatique des notes', () => {
  it('sans IA : la première phrase utile, courte', () => {
    expect(localTitle('Alors, idée pour le diaporama de Oslo : filmer Vigeland Park au lever du soleil et les hawker centres.')).toBe('Idée pour le diaporama de Oslo')
    expect(localTitle('Euh bon. Appeler le carreleur pour le devis')).toBe('Appeler le carreleur pour le devis')
    // V0.46 : deux mots suffisent (ils deviennent le titre, sans IA) ; une note vide n'en reçoit pas
    expect(needsTitle({ title: '', body: 'deux mots' })).toBe(true)
    expect(needsTitle({ title: '', body: '  ' })).toBe(false)
    expect(needsTitle({ title: 'Déjà', body: 'un texte assez long pour un titre' })).toBe(false)
    expect(needsTitle({ title: '', body: 'un texte assez long pour un titre' })).toBe(true)
  })
  describe('dans la base', () => {
    let db: CockpitDB
    beforeEach(async () => { db = new CockpitDB(`v45n-${Math.random()}`); A.useDb(db); await seed(db) })
    it('Haiku donne le titre, Annuler le retire ; un titre tapé n’est jamais remplacé', async () => {
      const n = await A.saveNote({ title: '', body: 'Pour le diaporama de Oslo il faudrait filmer Vigeland Park au lever du soleil' })
      const f = answer({ title: 'Diaporama Oslo : Vigeland Park' })
      const r = await autoTitleNote(n.id, { ep, fetchImpl: f as unknown as typeof fetch })
      expect(r).toMatchObject({ title: 'Diaporama Oslo : Vigeland Park', ai: true })
      expect((JSON.parse(String(f.mock.calls[0][1].body)) as { feature: string; engine: string }).feature).toBe('titre-note')
      expect((await db.notes.get(n.id))?.title).toBe('Diaporama Oslo : Vigeland Park')
      await r!.undo()
      expect((await db.notes.get(n.id))?.title).toBe('')
      await db.notes.update(n.id, { title: 'Mon titre' })
      expect(await autoTitleNote(n.id, { ep, fetchImpl: f as unknown as typeof fetch })).toBeNull()
    })
    it('hors ligne : la première phrase', async () => {
      const n = await A.saveNote({ title: '', body: 'Appeler le carreleur pour le devis de la salle de bain' })
      const r = await autoTitleNote(n.id, { ep: null })
      expect(r?.title).toBe('Appeler le carreleur pour le devis…')
      expect(r?.ai).toBe(false)
    })
  })
})

describe('V0.45 : même tâche, dite autrement', () => {
  it('candidats : notées à moins de 3 h d’écart, pas déjà des doublons mot pour mot, pas deux projets', () => {
    const a = task({ title: 'Appeler le garage pour la révision', createdAt: at(9) })
    const b = task({ title: 'Prendre rdv entretien voiture', createdAt: at(9, 30) })
    const c = task({ title: 'Acheter du pain', createdAt: at(4) })
    const d = task({ title: 'Appeler le garage pour la révision !', createdAt: at(9, 40) })
    const e = task({ title: 'Valise', projectId: 'p1', createdAt: at(9, 10) })
    const f = task({ title: 'Sac', projectId: 'p2', createdAt: at(9, 15) })
    const keys = candidatePairs([a, b, c, d, e, f], NOW).map((p) => `${p.a.title} / ${p.b.title}`)
    expect(keys).toContain('Appeler le garage pour la révision / Prendre rdv entretien voiture')
    expect(keys.some((k) => k.includes('pain'))).toBe(false)
    expect(keys).not.toContain('Appeler le garage pour la révision / Appeler le garage pour la révision !')
    expect(keys).not.toContain('Valise / Sac')
  })
  describe('dans la base', () => {
    let db: CockpitDB
    beforeEach(async () => { db = new CockpitDB(`v45d-${Math.random()}`); A.useDb(db); await seed(db) })
    it('Haiku juge une fois, le Cockpit propose, Fusionner garde la première, Annuler remet tout', async () => {
      await db.tasks.clear()
      const a = task({ title: 'Appeler le garage pour la révision', createdAt: at(9) })
      const b = task({ title: 'Prendre rdv entretien voiture', createdAt: at(9, 30), dueAt: at(18), projectId: 'auto' })
      const c = task({ title: 'Acheter un cadeau pour Camille', createdAt: at(9, 45) })
      await db.tasks.bulkPut([a, b, c])
      const f = answer({ same: [1] })
      expect(await checkLikelyDuplicates({ ep, now: NOW, fetchImpl: f as unknown as typeof fetch })).toBe(1)
      expect(f).toHaveBeenCalledTimes(1)
      // Déjà jugées : pas de nouvel appel
      await checkLikelyDuplicates({ ep, now: NOW, fetchImpl: f as unknown as typeof fetch })
      expect(f).toHaveBeenCalledTimes(1)
      const pairs = await likelyDuplicates(NOW)
      expect(pairs.map((p) => [p.a.title, p.b.title])).toEqual([['Appeler le garage pour la révision', 'Prendre rdv entretien voiture']])
      const r = await mergeDuplicate(pairs[0].a.id, pairs[0].b.id)
      const kept = await db.tasks.get(a.id)
      expect(kept).toMatchObject({ title: 'Appeler le garage pour la révision', dueAt: b.dueAt, projectId: 'auto' })
      expect(kept?.details).toContain('Prendre rdv entretien voiture')
      expect((await db.tasks.get(b.id))?.deletedAt).toBeTruthy()
      await r!.undo()
      expect((await db.tasks.get(b.id))?.deletedAt).toBeFalsy()
      expect((await db.tasks.get(a.id))?.dueAt).toBeUndefined()
      await rejectDuplicate(a.id, b.id)
      expect(await likelyDuplicates(NOW)).toEqual([])
    })
    it('sans IA : seulement si la moitié des mots forts sont communs', async () => {
      await db.tasks.clear()
      await db.tasks.bulkPut([
        task({ title: 'Réserver hôtel Oslo', createdAt: at(9) }),
        task({ title: 'Trouver un hôtel à Oslo près de Vigeland Park', createdAt: at(9, 20) }),
        task({ title: 'Appeler maman', createdAt: at(9, 25) }),
      ])
      expect(await checkLikelyDuplicates({ ep: null, now: NOW })).toBe(1)
    })
  })
})
