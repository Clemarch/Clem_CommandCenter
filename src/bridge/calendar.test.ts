import { describe, expect, it } from 'vitest'
import { parseCalendar, splitEntries } from './mailbox'
import { agendaOfDay } from '../domain/rules/dashboard'

describe('agenda venu du script Cockpit Sync', () => {
  const cal = 'COCKPIT-CAL/1 2026-12-07T06:00:00Z\n' + JSON.stringify([
    { id: 'E1', t: 'Réunion', s: '2026-12-07T13:00:00.000Z', e: '2026-12-07T14:00:00.000Z', a: 0, c: 'Travail', l: 'Salle 3' },
    { id: 'E2', t: 'Férié', s: '2026-12-07T00:00:00.000Z', e: '2026-12-08T00:00:00.000Z', a: 1 },
    { t: 'cassé', s: 'n’importe quoi', e: 'x' },
  ])

  it('le dépôt d’agenda n’est pas une capture ; le plus récent arrive en dernier', () => {
    const r = splitEntries([{ seq: 1, text: cal.replace('Réunion', 'Ancienne') }, { seq: 2, text: 'acheter du pain' }, { seq: 3, text: cal }])
    expect(r.plain).toEqual([{ externalId: 'ccin:mb2', text: 'acheter du pain' }])
    expect(r.calendars.map((c) => /Ancienne|Réunion/.exec(c.text)?.[0])).toEqual(['Ancienne', 'Réunion'])
  })

  it('lit les événements et ignore les lignes cassées', () => {
    const ev = parseCalendar(cal)!
    expect(ev).toHaveLength(2)
    expect(ev[0]).toEqual({ id: 'E1', title: 'Réunion', start: '2026-12-07T13:00:00.000Z', end: '2026-12-07T14:00:00.000Z', calendar: 'Travail', location: 'Salle 3' })
    expect(ev[1].allDay).toBe(true)
    expect(parseCalendar('COCKPIT-CAL/1\npas du json')).toBeNull()
  })

  it('l’agenda du jour montre les rendez-vous et les retire du temps libre', () => {
    const ev = parseCalendar(cal)!
    const now = new Date('2026-12-07T06:00:00.000Z')
    const a = agendaOfDay([], now, { events: ev })
    expect(a.items.map((i) => [i.kind, i.title])).toEqual([['event', 'Réunion']])
    expect(a.allDay.map((e) => e.title)).toEqual(['Férié'])
    const meeting = a.items[0]
    for (const f of a.free) expect(f.end <= meeting.start || f.start >= meeting.end).toBe(true)
  })
})
