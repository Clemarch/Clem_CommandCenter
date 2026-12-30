import { beforeEach, describe, expect, it } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { insertMention, mentionQuery, resolveMentions, searchMentions } from './mentions'
import { buildAnswerContext } from './answer'

let db: CockpitDB
beforeEach(async () => {
  db = new CockpitDB(`men-${Math.random()}`)
  A.useDb(db)
  await seed(db)
})

describe('mentions @ dans un message à Jarvis (V0.17)', () => {
  it('repère la mention en cours de frappe', () => {
    expect(mentionQuery('reporte @rés')).toBe('rés')
    expect(mentionQuery('@')).toBe('')
    expect(mentionQuery('mail@exemple.fr')).toBeNull()
    expect(mentionQuery('reporte @Réserver le bateau à demain')).toBe('Réserver le bateau à demain')
  })
  it('propose tâches, projets et notes ; insère et résout', async () => {
    const id = await A.createTask({ title: 'Réserver le bateau pour Río Ica' })
    await A.saveNote({ title: 'Bateaux du Draa', body: 'horaires' })
    const found = await searchMentions('bat')
    expect(found.map((m) => m.type).sort()).toEqual(['note', 'task'])
    const m = found.find((x) => x.id === id)!
    const text = insertMention('reporte @bat', m)
    expect(text).toBe('reporte @Réserver le bateau pour Río Ica ')
    expect(resolveMentions(`${text}à demain`, [m])).toEqual({ plain: 'reporte Réserver le bateau pour Río Ica à demain', focus: [m] })
    // Mention effacée du texte : plus de contexte
    expect(resolveMentions('reporte à demain', [m]).focus).toEqual([])
  })
  it('l’objet mentionné passe en tête du contexte de l’IA', async () => {
    const id = await A.createTask({ title: 'Réserver le bateau pour Río Ica', details: 'départ 8 h' })
    const ctx = await buildAnswerContext('c’est quoi le mieux ?', [], new Date(), [{ type: 'task', id, label: 'Réserver le bateau pour Río Ica' }])
    expect(ctx.text).toMatch(/L'utilisateur a mentionné : T\d+ « Réserver le bateau pour Río Ica »/)
    expect(ctx.text).toMatch(/tâche « Réserver le bateau pour Río Ica » .*départ 8 h/)
  })
})
