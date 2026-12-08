import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { parseTask, type Ctx } from './parse'
import { runJarvis } from './run'

const NOW2 = new Date(2026, 11, 8, 10, 0)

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

describe('V0.23.1 : une création de tâche passe d’abord par Claude', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v231-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW2)
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('avec l’IA : le titre et les niveaux viennent de Claude', async () => {
    await A.setMeta('syncUrl', 'https://box.example'); await A.setMeta('syncToken', 'k')
    const fetch = vi.fn(async () => new Response(JSON.stringify({ content: JSON.stringify({ confidence: 0.95, actions: [
      { type: 'task', title: 'Créer le profil Agil Cadre', due: '2026-12-08T18:00', importance: 2, urgency: 2 },
    ] }) }), { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    const r = await runJarvis('Agil Cadre créer profil pour fin de journée assez important et urgent', { fallback: 'ask', now: NOW2 })
    expect(fetch).toHaveBeenCalled()
    expect(r.ok).toBe(true)
    const t = (await db.tasks.toArray()).find((x) => x.title === 'Créer le profil Agil Cadre')
    expect(t).toMatchObject({ importance: 2, urgency: 2 })
  })

  it('sans IA (pas de boîte aux lettres) : le découpage local, sans appel réseau', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const r = await runJarvis("crée une tâche test pour aujourd'hui 18h hyper important", { fallback: 'ask', now: NOW2 })
    expect(fetch).not.toHaveBeenCalled()
    expect(r.ok).toBe(true)
    expect((await db.tasks.toArray()).find((x) => x.title === 'Test')).toMatchObject({ importance: 3 })
  })
})
