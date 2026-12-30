import { describe, expect, it } from 'vitest'
import { splitMessage, toneOf } from '../ui/message'
import { parseAiReply, type Refs } from './jarvis/ai'
import type { Ctx } from './jarvis/parse'
import { changesOf, describeChanges, headline, notesOf, plainRefs, sourceOf } from './jarvis/proposal'

const BUS = 'Bus Vanha Rauma → Vanha Porvoo'
const ctx = {
  lists: [], listItems: [], resolutions: [], projects: [], notes: [],
  tasks: [{ id: 't1', title: 'Réserver le bus', kind: 'task' }, { id: 't2', title: 'Payer le loyer', kind: 'task' }],
  events: [
    { id: 'bus', title: BUS, start: '2026-12-24T08:00', end: '2026-12-24T11:00' },
    { id: 'temple', title: 'Temple blanc', start: '2026-12-24T12:15', end: '2026-12-24T13:15' },
    { id: 'twin', title: BUS, start: '2026-12-24T08:00', end: '2026-12-24T11:00' },
  ],
} as unknown as Ctx
const refs: Refs = { L: [], I: [], R: [], P: [], T: ['t1', 't2'], N: [], E: ['bus', 'temple', 'twin'] }
const NOW = new Date('2026-12-23T19:00')

describe('V0.63 : une proposition de Jarvis, dite en clair', () => {
  const plan = parseAiReply(JSON.stringify({
    confidence: 0.9,
    actions: [{ type: 'eventEdit', event: 'E1', start: '2026-12-24T09:45', end: '2026-12-24T13:05' }, { type: 'eventDelete', event: 'E3' }],
    warning: 'Le billet donne un départ à 09h45. Le programme (arrivée à 11h00, E1, puis temple blanc à 12h15, E2) doit être décalé. E3 était un doublon de ce trajet.',
  }), refs, NOW, ctx)

  it('l’alerte ne montre plus aucun code interne', () => {
    expect(plan.warning).toBe(`Le billet donne un départ à 09h45. Le programme (arrivée à 11h00, puis temple blanc à 12h15) doit être décalé. « ${BUS} » était un doublon de ce trajet.`)
  })

  it('avant → après, et le doublon reconnu', () => {
    const [edit, del] = describeChanges(plan, ctx)
    expect(edit).toMatchObject({ action: 'Changer l’horaire', subject: BUS, rows: [{ label: 'Départ', from: '08h00', to: '09h45' }, { label: 'Arrivée', from: '11h00', to: '13h05' }] })
    expect(del).toMatchObject({ action: 'Retirer le doublon', dupe: true })
  })

  it('le bandeau tient en deux lignes', () => {
    expect(headline(describeChanges(plan, ctx))).toEqual({ title: BUS, row: { label: 'Départ', from: '08h00', to: '09h45' }, text: '1 doublon à retirer' })
  })

  it('retirer un événement unique, ou les deux, n’est pas « un doublon »', () => {
    const del = (ids: string[]) => describeChanges({ commands: ids.map((eventId) => ({ kind: 'eventDelete' as const, eventId })), summary: '' }, ctx)
    expect(del(['temple'])[0].action).toBe('Retirer du Calendrier')
    expect(del(['bus', 'twin']).every((c) => c.action === 'Retirer du Calendrier')).toBe(true)
  })

  it('plusieurs sujets : un compte, puis les noms', () => {
    const changes = describeChanges({ commands: [{ kind: 'task', title: 'Réserver l’hôtel', tags: [] }, { kind: 'note', title: 'Horaires' }] as never, summary: '' }, ctx)
    expect(headline(changes)).toEqual({ title: '2 changements', text: 'Réserver l’hôtel · Horaires' })
  })

  it('une proposition gardée avant la V0.63 reste lisible', () => {
    const old = { commands: [{}, {}], summary: 'x', confidence: 0.6, lines: [`Modifier l’événement : ${BUS} (24/12 09h45)`, `Retirer l’événement : ${BUS}`], warning: 'Arrivée à 11h00, E27, puis temple. E3 était un doublon.' }
    expect(changesOf(old)[1]).toEqual({ action: 'Retirer l’événement', subject: BUS })
    expect(notesOf(old)).toEqual(['Arrivée à 11h00, puis temple. Cet événement était un doublon.'])
  })

  it('un vrai « T2 » n’est pas pris pour un code', () => {
    expect(plainRefs('Visite de l’appartement T2 à 18h', refs, ctx)).toBe('Visite de l’appartement T2 à 18h')
    expect(plainRefs('Le T2 est loué', refs, ctx, 'Annonce : T2 meublé')).toBe('Le T2 est loué')
    expect(plainRefs('T2 est en retard', refs, ctx)).toBe('« Payer le loyer » est en retard')
    expect(plainRefs('Le bus (E1) part tôt', refs, ctx)).toBe('Le bus part tôt')
  })

  it('dit de quel e-mail ça vient', () => {
    expect(sourceOf('E-mail reçu\nDe : 12Go\nObjet : Ton billet 12Go\n\n…')).toBe('d’après l’e-mail « Ton billet 12Go »')
    expect(sourceOf('acheter du pain')).toBeUndefined()
  })
})

describe('V0.63 : les autres messages', () => {
  it('ce qui s’est passé, puis sur quoi', () => {
    expect(splitMessage('Tâche créée : Appeler maman')).toEqual({ title: 'Tâche créée', detail: 'Appeler maman' })
    expect(splitMessage('Jarvis IA · 2 actions · Tâche créée : A · Note créée : B')).toEqual({ title: '2 actions', detail: 'Tâche créée : A · Note créée : B' })
    expect(splitMessage('« Bilan : mars » est verrouillé')).toEqual({ title: '« Bilan : mars » est verrouillé' })
    expect(splitMessage('Photos et PDF repris : 1')).toEqual({ title: 'Photos et PDF repris : 1' })
    expect(splitMessage('Archivé')).toEqual({ title: 'Archivé' })
  })
  it('réussite, échec, ou simple information', () => {
    expect(toneOf('Tâche créée', true)).toBe('ok')
    expect(toneOf('Relève impossible', false)).toBe('warn')
    expect(toneOf('En pause : plus aucune connexion', false)).toBeUndefined()
  })
})
