import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { runJarvis } from './run'
import { parseBlockRequest } from './block'
import { stripTaskOrder } from './parse'

const NOW = new Date(2026, 11, 8, 13, 29)
// La phrase dictée telle quelle (la dictée a coupé « île »)
const SAID = 'créer une seule tâche pour toute cet après-midi, afin de réserver le bateau et l’hébergement pour la prochaine'

describe('Bloc de temps : « une seule tâche pour cet après-midi »', () => {
  it('lit la plage et le contenu, sans la consigne', () => {
    const b = parseBlockRequest(SAID, NOW)!
    expect(b.title).toBe("Réserver le bateau et l'hébergement pour la prochaine")
    expect([b.start.getHours(), b.end.getHours()]).toEqual([14, 18])
    expect(b.single).toBe(true)
    expect(parseBlockRequest('bloque-moi un créneau demain matin pour le dossier impôts', NOW)).toMatchObject({ title: 'Dossier impôts', label: 'demain matin' })
    expect(parseBlockRequest('mets une tâche ce soir pour appeler maman', NOW)?.title).toBe('Appeler maman')
    // Sans consigne, pas de bloc : « appeler le garage cet après-midi » reste une tâche simple
    expect(parseBlockRequest('appeler le garage cet après-midi', NOW)).toBeNull()
    // Déjà dans l'après-midi : le bloc part du prochain quart d'heure
    const late = parseBlockRequest('fais une tâche pour cet après-midi pour ranger le garage', new Date(2026, 11, 8, 15, 5))!
    expect([late.start.getHours(), late.start.getMinutes()]).toEqual([15, 15])
  })

  it('les consignes ne finissent plus dans un titre', () => {
    expect(stripTaskOrder('crée une tâche pour réserver le bateau')).toBe('réserver le bateau')
    expect(stripTaskOrder("créer une seule tâche afin de réserver le bateau et l'hébergement")).toBe("réserver le bateau et l'hébergement")
    expect(stripTaskOrder('peux-tu me créer une tâche pour appeler la banque')).toBe('appeler la banque')
    expect(stripTaskOrder('fais-moi un rappel pour sortir les poubelles')).toBe('sortir les poubelles')
    expect(stripTaskOrder('ajoute une tâche : acheter des piles')).toBe('acheter des piles')
    expect(stripTaskOrder('Faire une tarte aux pommes')).toBe('Faire une tarte aux pommes')
  })
})

describe('Bloc de temps, bout à bout', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`block-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  for (const auto of [true, false]) {
    it(`la tâche citée${auto ? ' (fiche ouverte)' : ''} devient le bloc de l'après-midi, rien n'est créé`, async () => {
      const id = await A.createTask({ title: 'Réserver le bateau', tags: [] })
      const r = await runJarvis(SAID, { fallback: 'task', now: NOW, focus: [{ type: 'task', id, label: 'Réserver le bateau', ...(auto ? { auto: true } : {}) }] })
      expect(r.ok).toBe(true)
      expect(r.message).toMatch(/^Compris : une seule tâche cet après-midi \(14:00–18:00\)/)
      const all = (await db.tasks.toArray()).filter((t) => !t.deletedAt)
      expect(all).toHaveLength(1)
      expect(all[0].title).toBe("Réserver le bateau et l'hébergement pour la prochaine")
      expect(new Date(all[0].dueAt!).getHours()).toBe(14)
      expect(all[0].timed).toBe(true)
      expect(all[0].durationMin).toBe(240)
      await r.undo!()
      expect((await db.tasks.get(id))!.title).toBe('Réserver le bateau')
    })
  }

  it('deux tâches citées et « une seule » : regroupées dans la première', async () => {
    const a = await A.createTask({ title: 'Réserver le bateau', tags: [] })
    const b = await A.createTask({ title: 'Réserver l’hébergement', tags: [] })
    const r = await runJarvis(SAID, { fallback: 'task', now: NOW, focus: [{ type: 'task', id: a, label: 'Réserver le bateau' }, { type: 'task', id: b, label: 'Réserver l’hébergement' }] })
    expect(r.message).toContain('regroupé')
    expect((await db.tasks.get(b))!.deletedAt).toBeTruthy()
  })

  it('sans tâche citée : une nouvelle tâche, sans la consigne dans le titre', async () => {
    const r = await runJarvis(SAID, { fallback: 'task', now: NOW })
    expect(r.ok).toBe(true)
    const [t] = await db.tasks.toArray()
    expect(t.title).toBe("Réserver le bateau et l'hébergement pour la prochaine")
    expect(t.durationMin).toBe(240)
  })
  it('« garde-moi le créneau de 14h à 16h pour réserver le bateau » cale la tâche existante, sans doublon', async () => {
    const id = await A.createTask({ title: 'Réserver le bateau', tags: [] })
    const r = await runJarvis('garde-moi le créneau de 14h à 16h pour réserver le bateau', { fallback: 'task', now: NOW })
    expect(r.ok).toBe(true)
    const all = (await db.tasks.toArray()).filter((t) => !t.deletedAt)
    expect(all.map((t) => t.id)).toEqual([id])
    expect(all[0].durationMin).toBe(120)
  })
  it('« rappelle-moi cet aprem de réserver le bateau » ne crée pas de doublon', async () => {
    await A.createTask({ title: 'Réserver le bateau', tags: [] })
    const r = await runJarvis('rappelle-moi cet aprem de réserver le bateau', { fallback: 'task', now: NOW })
    expect(r.message).toContain('existait déjà')
    expect(await db.tasks.count()).toBe(1)
  })
})
