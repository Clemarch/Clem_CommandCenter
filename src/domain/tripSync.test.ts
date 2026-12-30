import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { addEvent, applyCalendarBack, getDrafts, knownEvents, removeAnyEvent } from './calendar'
import { resetGraphCache } from './network'
import { answerQuestion } from './jarvis/answer'
import { getJournal, undoJournal } from './jarvis/journal'
import { runJarvis } from './jarvis/run'
import { receiveTrip } from './jarvis/tripCalendar'
import { programEvents } from './program'
import { getTrips } from './tripImport'

/** Voyage inventé : la v2 remplace le détour par Sintra par un minivan vers la frontière, et avance le bateau. */
const NOW = new Date(2027, 3, 5, 9, 0)
const carnet = (v: number) => `PORTUGAL
Du lundi 5 au jeudi 8 avril 2027
Version ${v} du ${v} avril 2027

L'ESSENTIEL
Maintenant : réserver le guide.

LUNDI 5 AVRIL — Lisbonne
• 14h · Tour de Belém
On dort : Alfama

MARDI 6 AVRIL — ${v === 1 ? 'Sintra' : 'La frontière'}
${v === 1 ? '• 9h-10h · Bus vers Sintra\n• 16h-17h · Train retour Sintra' : '• 13h-15h · Minivan vers la frontière'}
On dort : Porto

MERCREDI 7 AVRIL — Douro
• ${v === 1 ? '10h30' : '9h30'}-12h · Bateau lent du Douro
On dort : Pinhão

JEUDI 8 AVRIL — Retour
• 8h-11h · Train Porto → Lisbonne

SOURCES
Blogs divers et offices de tourisme consultés en ligne pour préparer le voyage, avec les horaires donnés à titre indicatif.
`
const send = (v: number) => receiveTrip(new Blob([`v${v}`], { type: 'application/pdf' }), 'portugal', carnet(v), `voici la v${v}`, NOW)
const hm = (iso: string) => new Date(iso).toTimeString().slice(0, 5)
const cal = async () => (await knownEvents()).map((e) => `${new Date(e.start).getDate()} ${hm(e.start)} ${e.title}`).sort()

describe('V0.68 : le Calendrier suit la nouvelle version du guide', () => {
  let db: CockpitDB
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    db = new CockpitDB(`sync-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
    await A.setMeta('scriptVersion', 'V0.22')
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
  /** Le script est passé : ce qui était en route est dans le Calendrier, avec un identifiant iOS. */
  const synced = async () => {
    const list = await getDrafts()
    await applyCalendarBack(`X\n${JSON.stringify({ v: 'V0.22', done: list.map((d) => ({ id: d.id, op: d.status === 'remove' ? 'remove' : 'save', ok: 1, ios: d.iosId ?? `ios-${d.id}` })) })}`)
    const before = ((await A.getMeta<{ events: never[] }>('calendar'))?.events ?? []) as Array<{ id: string }>
    const events = [...before.filter((e) => !list.some((d) => (d.iosId ?? `ios-${d.id}`) === e.id)), ...list.filter((d) => d.status !== 'remove').map((d) => ({ id: d.iosId ?? `ios-${d.id}`, title: d.title, start: d.start, end: d.end }))]
    vi.setSystemTime(new Date(Date.now() + 60_000))
    await A.setMeta('calendar', { at: new Date().toISOString(), events: [...new Map(events.map((e) => [e.id, e])).values()] })
  }
  const v1 = async () => { await send(1); await runJarvis('ok', { now: NOW }); await synced() }
  const V2 = ['6 13:00 Minivan vers la frontière', '7 09:30 Bateau lent du Douro', '8 08:00 Train Porto → Lisbonne']

  it('ajoute, déplace et retire tout seul, sans toucher à tes rendez-vous ni au programme ; puis se tait', async () => {
    await v1()
    expect(await cal()).toHaveLength(4)
    await addEvent({ title: 'Dîner chez Inès', start: new Date(2027, 3, 6, 20).toISOString(), confirm: false, noAutoTasks: true })
    const r = await send(2)
    expect(r.message).toContain('J’ai mis ton Calendrier à jour')
    expect(r.message).toContain('Retirer : Bus vers Sintra')
    expect(r.message).toContain('9h30 à 12h (était 10h30)')
    expect(r.clarify).toBeUndefined()
    expect(await cal()).toEqual(['6 13:00 Minivan vers la frontière', '6 20:00 Dîner chez Inès', ...V2.slice(1)])
    // Le programme du carnet n'a reçu aucune retouche
    expect(Object.values(await getTrips())[0].edits ?? []).toEqual([])
    await synced()
    expect((await runJarvis('mets à jour le calendrier avec la v2', { now: NOW })).message).toContain('il est à jour')
  })

  it('« Annuler » dans la discussion remet le Calendrier, même après le passage du script', async () => {
    await v1()
    const before = await cal()
    await send(2)
    await synced()
    const e = (await getJournal()).at(-1)!
    expect((await undoJournal(e.id)).ok).toBe(true)
    expect(await cal()).toEqual(before)
    expect(Object.values(await getTrips())[0].version).toBe(1)
  })

  it('« met à jour le calendrier » agit tout de suite ; une trace douteuse est demandée', async () => {
    await v1()
    await A.setMeta('jarvisAutonomy', 'suggest')
    const p = await send(2)
    expect(p.clarify?.review?.length).toBe(4)
    expect(await cal()).toHaveLength(4)
    await A.setMeta('jarvisAutonomy', 'balanced')
    // Créé autrement, d'après l'ancienne version : le titre diffère
    await addEvent({ title: 'Trajet Sintra', start: new Date(2027, 3, 6, 9, 30).toISOString(), confirm: false, noAutoTasks: true })
    const r = await runJarvis('Mets à jour le calendrier sur la base du guide v2', { now: NOW })
    expect(r.clarify).toBeTruthy()
    expect(r.message).toContain('Trajet Sintra')
    expect(await cal()).toEqual(['6 09:30 Trajet Sintra', ...V2])
    await runJarvis('oui', { now: NOW })
    expect(await cal()).toEqual(V2)
  })

  it('un trajet que tu as déplacé toi-même n’est pas corrigé d’office', async () => {
    await v1()
    const c = (await A.getMeta<{ at: string; events: Array<{ title: string; start: string; end: string }> }>('calendar'))!
    const boat = c.events.find((e) => /Bateau/.test(e.title))!
    boat.start = new Date(2027, 3, 7, 10, 0).toISOString()
    await A.setMeta('calendar', c)
    await send(2)
    expect(await cal()).toContain('7 10:00 Bateau lent du Douro')
  })

  it('retirer l’ancien bateau ne retire pas le nouveau du programme', async () => {
    await v1()
    await send(2)
    const old = await addEvent({ title: 'Bateau lent du Douro', start: new Date(2027, 3, 7, 10, 30).toISOString(), confirm: false, noAutoTasks: true })
    const { execute } = await import('./jarvis/run')
    await execute({ kind: 'eventDelete', eventId: old.draft.id })
    expect(programEvents(Object.values(await getTrips())).some((e) => /Bateau/.test(e.title))).toBe(true)
  })

  it('posé dans le Calendrier mais pas encore dans sa copie : pas de doublon', async () => {
    await send(1)
    await runJarvis('ok', { now: NOW })
    const at = new Date(Date.now() - 1000).toISOString()
    await applyCalendarBack(`X\n${JSON.stringify({ v: 'V0.22', done: (await getDrafts()).map((d) => ({ id: d.id, op: 'save', ok: 1, ios: `i-${d.id}` })) })}`)
    await A.setMeta('calendar', { at, events: [] })
    expect((await runJarvis('mets à jour le calendrier avec la v1', { now: NOW })).message).toContain('il est à jour')
  })

  it('à la question « as-tu bien mis à jour ? », le bouton qui corrige est toujours là', async () => {
    await v1()
    await A.setMeta('jarvisAutonomy', 'suggest')
    await send(2)
    await A.setMeta('jarvisAutonomy', 'balanced')
    await A.setMeta('syncUrl', 'https://box.example'); await A.setMeta('syncToken', 'k')
    const sent: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      const chat = String(_u).includes('/ai/chat')
      if (chat) sent.push(String(init.body))
      const content = sent.length === 1 ? { look: [{ trip: true }] } : { answer: 'Pas tout à fait : il manque le minivan.', refs: [], actions: [] }
      return new Response(JSON.stringify({ content: JSON.stringify(content) }), { status: 200 })
    }))
    const a = await answerQuestion('est ce que tu as bien mis à jour le calendrier sur la base du pdf v2 ?', { now: NOW, preferAi: true })
    expect(sent[1]).toContain('En retard sur ce carnet')
    expect(sent[1]).toMatch(/E\d+ Retirer : Bus vers Sintra/)
    expect(a.actions.map((x) => x.label)).toEqual(['Mettre le Calendrier à jour (4 changements)'])
    expect((await a.actions[0].run()).ok).toBe(true)
    expect(await cal()).toEqual(V2)
    expect((await getJournal()).at(-1)?.snapshots?.length).toBeGreaterThan(0)
  })

  it('un événement retiré puis annulé après le passage du script est recréé', async () => {
    await A.setMeta('calendar', { at: NOW.toISOString(), events: [{ id: 'x1', title: 'Dentiste', start: new Date(2027, 3, 9, 10).toISOString(), end: new Date(2027, 3, 9, 11).toISOString() }] })
    const r = await removeAnyEvent('x1')
    await synced()
    expect(await cal()).toEqual([])
    await (r.ok && r.undo?.())
    expect(await cal()).toEqual(['9 10:00 Dentiste'])
  })
})
