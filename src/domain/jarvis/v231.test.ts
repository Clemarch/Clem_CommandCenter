import { describe, it, expect } from 'vitest'
import { parseTask, type Ctx } from './parse'

const ctx = { lists: [], projects: [], tasks: [], resolutions: [], rules: [] } as unknown as Ctx
const now = new Date(2026, 11, 9, 2, 54)
const p = (s: string) => parseTask(s, ctx, now) as unknown as { title: string; importance?: number; urgency?: number; dueAt?: string }
const hour = (iso?: string) => (iso ? new Date(iso).getHours() : undefined)

describe('V0.23.1 : intensité et moments de la journée hors du titre', () => {
  it('« hyper important » donne une importance haute et sort du titre', () => {
    const r = p("Crée une tache test pour aujourd'hui 9h hyper important")
    expect(r.title).toBe('Test'); expect(r.importance).toBe(3); expect(hour(r.dueAt)).toBe(9)
  })
  it('« pour fin de journée assez important et urgent »', () => {
    const r = p("« Agil Cadre - Créer profil » pour aujourd'hui fin de journée assez important et urgent")
    expect(r.title).toBe('Agil Cadre - Créer profil'); expect(r.importance).toBe(2); expect(r.urgency).toBe(2); expect(hour(r.dueAt)).toBe(18)
  })
  it('« pas très urgent », « en fin de matinée », « en début d’après-midi »', () => {
    expect(p('appeler la banque demain en fin de matinée, pas très urgent')).toMatchObject({ title: 'Appeler la banque', urgency: 0 })
    const r = p("envoyer le devis en début d'après-midi très urgent")
    expect(r.title).toBe('Envoyer le devis'); expect(r.urgency).toBe(3); expect(hour(r.dueAt)).toBe(14)
  })
  it('un moment sans préposition ni date reste dans le titre, « critique » au milieu aussi', () => {
    expect(p('préparer le café du matin').title).toBe('Préparer le café du matin')
    expect(p('lire la critique du film')).toMatchObject({ title: 'Lire la critique du film', importance: undefined })
  })
})
