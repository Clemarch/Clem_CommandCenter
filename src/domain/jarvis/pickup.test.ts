import { describe, expect, it } from 'vitest'
import { nextOpening, openingsOf } from './pickup'
import { parseAiReply, type Refs } from './ai'

const refs: Refs = { L: [], I: [], R: [], P: [], T: [], N: [], E: [] }
// Vendredi 11 décembre 2026, 20:00
const now = new Date(2026, 11, 11, 20, 0)
const relais = [{ days: [1, 2, 3, 4, 5], open: '09:00', close: '12:30' }, { days: [1, 2, 3, 4, 5], open: '14:30', close: '19:00' }, { days: [6], open: '09:00', close: '12:00' }]

describe('colis à retirer (V0.26)', () => {
  it('horaires lus : les plages incohérentes sont écartées', () => {
    expect(openingsOf([{ days: [1, 9], open: '09:00', close: '18:00' }, { days: [2], open: '18:00', close: '09:00' }, 'x'])).toEqual([{ days: [1], open: '09:00', close: '18:00' }])
  })

  it('le créneau tombe quand le point est ouvert : samedi matin, puis 17:30 en semaine', () => {
    const d = nextOpening(relais, now)!
    expect([d.getDay(), d.getHours(), d.getMinutes()]).toEqual([6, 10, 0])
    // fermé le week-end : lundi 17:30
    const m = nextOpening([relais[0], relais[1]], now)!
    expect([d.getDate() + 2, m.getHours(), m.getMinutes()]).toEqual([m.getDate(), 17, 30])
    // ouvert seulement le matin : au plus près de la préférence, avant la fermeture
    const am = nextOpening([{ days: [1], open: '08:00', close: '11:00' }], now)!
    expect([am.getDay(), am.getHours(), am.getMinutes()]).toEqual([1, 10, 45])
  })

  it('l’agenda compte : un rendez-vous sur le créneau le décale, sinon le jour suivant', () => {
    const sat = (h: number, m = 0) => new Date(2026, 11, 12, h, m).getTime()
    const d = nextOpening(relais, now, undefined, undefined, [{ start: sat(9, 30), end: sat(11) }])!
    expect([d.getDay(), d.getHours(), d.getMinutes()]).toEqual([6, 11, 0])
    const full = nextOpening(relais, now, undefined, undefined, [{ start: sat(8), end: sat(13) }])!
    expect([full.getDay(), full.getHours(), full.getMinutes()]).toEqual([1, 17, 30])
  })

  it('aucun créneau avant la date limite = null', () => {
    expect(nextOpening([relais[0], relais[1]], now, undefined, new Date(2026, 11, 13, 23, 59))).toBeNull()
  })

  it('pickup → tâche de retrait calée, détails (adresse, horaires, code), doute si horaires absents', () => {
    const plan = parseAiReply(JSON.stringify({ confidence: 0.9, actions: [
      { type: 'pickup', what: 'le colis Zalando', place: 'Relais Tabac du Centre, Lyon', address: '12 rue Mercière', hours: relais, until: '2026-12-21', code: '482913' },
      { type: 'pickup', what: 'la commande Fnac', place: 'Fnac Bellecour' },
    ] }), refs, now)
    const [t, f] = plan.commands
    expect(t.kind).toBe('task')
    if (t.kind !== 'task' || f.kind !== 'task') return
    expect(t.title).toBe('Retirer le colis Zalando (Relais Tabac du Centre)')
    expect(new Date(t.dueAt!).getDay()).toBe(6)
    expect(new Date(t.hardDeadline!).getHours()).toBe(23)
    expect(t.details).toContain('Code de retrait : 482913')
    expect(t.details).toContain('lun-ven 09:00-12:30')
    expect(t.tags).toEqual(['colis'])
    expect(f.details).toContain('Horaires non précisés')
    expect(plan.doubts?.[0]).toMatch(/Horaires de Fnac Bellecour absents/)
  })
})
