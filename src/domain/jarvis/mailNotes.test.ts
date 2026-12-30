import { describe, expect, it } from 'vitest'
import type { Task } from '../../db/types'
import { foldMailNotes } from './mailNotes'
import type { Command } from './parse'

const note = (title: string, body: string, more = {}): Command => ({ kind: 'note', title, body, ...more }) as Command
const task = (id: string, title: string) => ({ id, title }) as Task
const ctx = { tasks: [task('t1', 'Réserver le bateau pour Cham'), task('t2', 'Appeler la banque')], notes: [{ id: 'n1', title: 'Appartement Lisbonne : infos pratiques' }] }
const event: Command = { kind: 'event', title: 'Bus Rio Ica → Hue', start: '2027-03-11T09:45:00+07:00' }

describe('V0.65 : pas de mini-note tirée d’un e-mail', () => {
  it('l’information courte va dans l’événement, sinon la tâche du plan', () => {
    const a = foldMailNotes([event, note('Bagages', 'Un seul sac en soute.')], ctx)
    expect(a.commands).toEqual([{ ...event, notes: 'Bagages : Un seul sac en soute.' }])
    const t = { kind: 'task', title: 'Payer la caution', details: 'Avant lundi', tags: [] } as unknown as Command
    expect(foldMailNotes([note('Caution', 'Virement possible.'), t], ctx).commands).toEqual([{ ...t, details: 'Avant lundi\nCaution : Virement possible.' }])
  })

  it('sinon la tâche existante du même sujet ; sinon elle est seulement dite', () => {
    expect(foldMailNotes([note('Bateau Cham', 'Le quai a changé.')], ctx).commands).toEqual([{ kind: 'edit', taskId: 't1', patch: { addDetails: 'Bateau Cham : Le quai a changé.' } }])
    expect(foldMailNotes([note('Colis', 'Expédié ce matin.')], ctx)).toEqual({ commands: [], said: ['Colis : Expédié ce matin.'] })
    // Un code promo ne vaut pas une note
    expect(foldMailNotes([note('Offre', 'Code promo SOLEIL.')], ctx).commands).toEqual([])
  })

  it('une donnée de référence s’ajoute à la note du sujet, sinon reste une proposition ; une vraie note ne bouge pas', () => {
    expect(foldMailNotes([note('Appartement Lisbonne', 'Digicode 4471B')], ctx).commands).toEqual([{ kind: 'noteEdit', noteId: 'n1', append: 'Appartement Lisbonne : Digicode 4471B' }])
    const wifi = note('Maison', 'Mot de passe wifi : soleil')
    expect(foldMailNotes([wifi], ctx).commands).toEqual([wifi])
    const long = [note('Guide', 'mot '.repeat(60))]
    expect(foldMailNotes(long, ctx).commands).toBe(long)
  })
})
