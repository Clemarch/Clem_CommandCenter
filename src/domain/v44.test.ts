import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import type { List, ListItem, Task } from '../db/types'
import { cleanTaskTitle, stripTaskLabel } from './jarvis/parse'
import { askAi, ESCALATE_BELOW, multiCount, tierOf, toCommand } from './jarvis/ai'
import { actionFor, dateIn, homeCity, leadFor, LIFE_TEMPLATE, lifeForAi, parseLifeDates, dueLifeDates } from './life/context'
import { cityOf, isOutdoor, judge, type Hourly } from './life/weather'
import { runLifeDaily, syncLifeDates, weatherAlerts } from './life/daily'
import { hereSnapshot, placeKey } from './here'
import { widgetSnapshot } from '../bridge/widget'

const NOW = new Date(2026, 11, 16, 8, 0) // mercredi 16 décembre 2026, 8:00

describe('V0.44 : jamais « Tâche : » dans un titre', () => {
  it('retire l’étiquette en tête, garde les vrais sujets', () => {
    const cases: Array<[string, string]> = [
      ['Tâche : Appeler maman', 'Appeler maman'],
      ['Tâche appeler le garage', 'appeler le garage'],
      ['Tâche - payer la facture', 'payer la facture'],
      ['Nouvelle tâche : réserver le resto', 'réserver le resto'],
      ['Tâche pour réserver l’hôtel', 'réserver l’hôtel'],
      ['Rappel : rappeler Paul', 'rappeler Paul'],
      ['To-do : laver la voiture', 'laver la voiture'],
      ['Tâche importante : payer les impôts', 'payer les impôts'],
      ['Tâche « Acheter du pain »', 'Acheter du pain'],
      ['Tâches administratives', 'Tâches administratives'],
      ['Tâche ménagère', 'Tâche ménagère'],
      ['Rappel vaccin', 'Rappel vaccin'],
      ['Tâche de fond', 'Tâche de fond'],
      ['Rappeler Paul', 'Rappeler Paul'],
    ]
    for (const [a, b] of cases) expect(stripTaskLabel(a), a).toBe(b)
    expect(cleanTaskTitle('Crée une tâche : appeler la banque')).toBe('Appeler la banque')
  })
  it('l’IA ne peut plus l’écrire : le titre est nettoyé en lisant sa réponse', () => {
    const refs = { L: [], I: [], R: [], P: [], T: [], N: [], E: [] }
    const c = toCommand({ type: 'task', title: 'Tâche : appeler le plombier' }, refs, NOW)
    expect(c).toMatchObject({ kind: 'task', title: 'Appeler le plombier' })
    expect(toCommand({ type: 'note', title: 'Note : idées cadeaux', body: 'x' }, refs, NOW)).toMatchObject({ title: 'idées cadeaux' })
    expect(toCommand({ type: 'event', title: 'Événement : Dîner chez Paul', start: '2026-12-19T20:00' }, refs, NOW)).toMatchObject({ title: 'Dîner chez Paul' })
  })
  describe('dans la base', () => {
    let db: CockpitDB
    beforeEach(async () => { db = new CockpitDB(`v44a-${Math.random()}`); A.useDb(db); await seed(db) })
    it('createTask et updateTask nettoient, et la réparation unique corrige les anciennes tâches', async () => {
      const id = await A.createTask({ title: 'Tâche : appeler maman' })
      expect((await db.tasks.get(id))?.title).toBe('Appeler maman')
      await A.updateTask(id, { title: 'Tâche - appeler papa' })
      expect((await db.tasks.get(id))?.title).toBe('Appeler papa')
      await db.tasks.update(id, { title: 'Tâche : rappeler Paul' })
      expect(await A.repairTaskLabels()).toBe(1)
      expect((await db.tasks.get(id))?.title).toBe('Rappeler Paul')
      await db.tasks.update(id, { title: 'Tâche : encore' })
      expect(await A.repairTaskLabels()).toBe(0)
    })
  })
})

describe('V0.44 : Haiku plus souvent', () => {
  it('le quotidien reste à Haiku, le raisonnement va à Sonnet', () => {
    for (const t of ['range ça dans mes notes', 'toutes les tâches du projet X à lundi', 'cale le dentiste à 14h', 'fais le bilan de ma semaine', 'ajoute du lait et appelle maman']) expect(tierOf(t), t).toBe('fast')
    expect(tierOf('range ça', 'un e-mail court de confirmation')).toBe('fast')
    for (const t of ['organise ma journée', 'replanifie cet après-midi', 'découpe le projet en étapes', 'et si je décale le devis ?', 'fais la synthèse de mes notes']) expect(tierOf(t), t).toBe('heavy')
    // V0.45 : un long contenu joint reste à Haiku (seul un itinéraire va à Sonnet)
    expect(tierOf('range ça', 'x'.repeat(3500))).toBe('fast')
    expect(tierOf('ajoute ça', 'Itinéraire : Jour 1 : Bangkok')).toBe('heavy')
    expect(multiCount('ajoute du lait, puis reporte le garage et note le code')).toBe(3)
    expect(tierOf('ajoute du lait, puis reporte le garage et note le code')).toBe('heavy')
  })
  it('Haiku ne passe la main que s’il ne trouve rien ou devine vraiment', async () => {
    expect(ESCALATE_BELOW).toBe(0.5)
    const tiers: string[] = []
    const reply = (confidence: number) => vi.fn(async (_u: string, init: RequestInit) => {
      tiers.push((JSON.parse(String(init.body)) as { tier: string }).tier)
      return new Response(JSON.stringify({ content: JSON.stringify({ actions: [{ type: 'task', title: 'Appeler maman' }], confidence }) }))
    })
    const ctx = { lists: [], listItems: [], resolutions: [], projects: [], tasks: [] }
    await askAi({ url: 'https://box', token: 't' }, 'appeler maman', ctx, NOW, reply(0.6) as unknown as typeof fetch)
    expect(tiers).toEqual(['fast'])
    tiers.length = 0
    await askAi({ url: 'https://box', token: 't' }, 'appeler maman', ctx, NOW, reply(0.4) as unknown as typeof fetch)
    expect(tiers).toEqual(['fast', 'heavy'])
  })
})

describe('V0.44 : Mon contexte', () => {
  const text = `# Mon contexte
## Moi
- Ville : Lyon
## Anniversaires
- Maman : 21/12/1966
- Inoushka : 24 juillet
## Échéances
- Passeport : expire le 10/03/2027
- Contrôle technique : 01/2027
- Assurance habitation : 01/02 chaque année (rappel 2 mois avant)
- Vieux permis : 10/01/2020
## Santé
- Allergique aux noix
`
  it('lit les dates dans tous les formats', () => {
    expect(dateIn('12/03')).toEqual({ day: 12, month: 3, year: undefined })
    expect(dateIn('12/03/1990')).toEqual({ day: 12, month: 3, year: 1990 })
    expect(dateIn('03/2027')).toEqual({ day: 1, month: 3, year: 2027 })
    expect(dateIn('2027-05-10')).toEqual({ day: 10, month: 5, year: 2027 })
    expect(dateIn('le 1er mars')).toEqual({ day: 1, month: 3, year: undefined })
    expect(dateIn('mi-mai chaque année')).toEqual({ day: 15, month: 5, year: undefined })
    expect(dateIn('rien ici')).toBeNull()
  })
  it('anniversaires, échéances, avance du rappel, âge', () => {
    const d = parseLifeDates(text, NOW)
    const by = (l: string) => d.find((x) => x.label === l)!
    expect(by('Maman')).toMatchObject({ kind: 'birthday', age: 60, leadDays: 7, yearly: true })
    expect(by('Maman').on).toEqual(new Date(2026, 11, 21))
    expect(by('Inoushka').on).toEqual(new Date(2027, 6, 24))
    expect(by('Passeport')).toMatchObject({ kind: 'deadline', leadDays: 120, yearly: false })
    expect(by('Contrôle technique')).toMatchObject({ leadDays: 30 })
    expect(by('Assurance habitation')).toMatchObject({ leadDays: 60, yearly: true })
    expect(d.find((x) => x.label === 'Vieux permis')).toBeUndefined()
    expect(dueLifeDates(d, NOW).map((x) => x.label)).toEqual(['Maman', 'Contrôle technique', 'Assurance habitation', 'Passeport'])
    expect(actionFor(by('Passeport'))).toBe('Renouveler le passeport')
    expect(actionFor(by('Maman'))).toBe('Préparer l’anniversaire de Maman (60 ans)')
    expect(leadFor('deadline', 'Dentiste', 'Dentiste : 03/2027 (rappel 3 semaines avant)')).toBe(21)
    expect(homeCity(text)).toBe('Lyon')
  })
  it('ce que Jarvis reçoit : court, sans les rubriques vides du modèle', () => {
    expect(lifeForAi(LIFE_TEMPLATE)).toBe('# Mon contexte\n## Échéances\n- Déclaration d\'impôts : mi-mai chaque année')
    const s = lifeForAi(text)
    expect(s).toContain('Allergique aux noix')
    expect(lifeForAi('x'.repeat(3000)).length).toBe(1500)
  })

  describe('dans la base', () => {
    let db: CockpitDB
    beforeEach(async () => {
      db = new CockpitDB(`v44b-${Math.random()}`)
      A.useDb(db)
      await seed(db)
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(NOW)
    })
    afterEach(() => vi.useRealTimers())

    it('pose les dates au Calendrier et crée les rappels une seule fois, avec les idées de cadeaux', async () => {
      const gifts = (await db.lists.toArray()).find((l) => /cadeau/i.test(l.name))!
      await A.addListItem(gifts.id, 'Écharpe pour Maman')
      const r = await syncLifeDates(text, NOW)
      expect(r.tasks).toEqual(['Préparer l’anniversaire de Maman (60 ans)', 'Prendre rendez-vous pour le contrôle technique', 'Revoir ou résilier : Assurance habitation', 'Renouveler le passeport'])
      expect(r.events).toContain('🎂 Anniversaire de Maman (60 ans)')
      expect(r.events).toContain('📌 Passeport')
      expect(r.events).not.toContain('🎂 Anniversaire de Inoushka') // dans plus de 45 jours
      const tasks = await db.tasks.toArray()
      const mom = tasks.find((t) => t.title.startsWith('Préparer l’anniversaire'))!
      expect(mom.details).toContain('Écharpe pour Maman')
      expect(mom.tags).toContain('vie')
      expect(new Date(mom.hardDeadline!).getDate()).toBe(21)
      const again = await syncLifeDates(text, NOW)
      expect(again).toEqual({ events: [], tasks: [] })
      const drafts = (await A.getMeta<Array<{ title: string; allDay?: boolean }>>('calOut')) ?? []
      expect(drafts.find((x) => x.title.startsWith('🎂'))?.allDay).toBe(true)
    })

    it('sans calendrier si on le coupe ; le passage quotidien ne relit qu’une fois par jour', async () => {
      await A.setMeta('lifeCalendar', false)
      await A.setMeta('weatherOn', false)
      await A.setMeta('lifeContext', text)
      const fetchImpl = vi.fn(async () => new Response('{}', { status: 500 }))
      const r = await runLifeDaily(NOW, fetchImpl as unknown as typeof fetch)
      expect(r?.message).toMatch(/^Mon contexte : 4 rappels/)
      expect((await A.getMeta<unknown[]>('calOut')) ?? []).toHaveLength(0)
      expect(await runLifeDaily(NOW, fetchImpl as unknown as typeof fetch)).toBeNull()
    })
  })
})

describe('V0.44 : météo sur tes sorties', () => {
  const ev = (title: string, location?: string, start = new Date(2026, 11, 19, 14).toISOString(), end = new Date(2026, 11, 19, 17).toISOString()) => ({ id: title, title, start, end, ...(location ? { location } : {}) })
  const hourly = (rain: number, temp = 12, wind = 10): Hourly => {
    const time: string[] = []
    for (let d = 16; d <= 23; d++) for (let h = 0; h < 24; h++) time.push(`2026-12-${d}T${String(h).padStart(2, '0')}:00`)
    return { time, precipitation_probability: time.map((t) => (t.startsWith('2026-12-19T15') ? rain : 5)), temperature_2m: time.map(() => temp), wind_speed_10m: time.map(() => wind) }
  }
  it('reconnaît les sorties en extérieur', () => {
    expect(isOutdoor(ev('Pique-nique au parc'))).toBe(true)
    expect(isOutdoor(ev('Rando au Salève'))).toBe(true)
    expect(isOutdoor(ev('Apéro', 'Parc de la Tête d’Or, Lyon'))).toBe(true)
    expect(isOutdoor(ev('Cinéma avec Paul'))).toBe(false)
    expect(isOutdoor(ev('Réunion budget'))).toBe(false)
    expect(cityOf('12 rue de la Paix, 75002 Paris')).toBe('Paris')
  })
  it('signale pluie, chaleur, vent sur la plage horaire, avec une alternative', () => {
    expect(judge(ev('Pique-nique'), hourly(80))).toMatchObject({ what: 'Pluie probable (80 %)', icon: '🌧️' })
    expect(judge(ev('Pique-nique'), hourly(10))).toBeNull()
    expect(judge(ev('Pique-nique'), hourly(10, 35))?.what).toBe('Forte chaleur (35 °C)')
    expect(judge(ev('Pique-nique'), hourly(10, 12, 60))?.what).toBe('Vent fort (60 km/h)')
  })
  it('cherche le lieu (ou la ville de la fiche) puis les prévisions Open-Meteo, sans envoyer le titre', async () => {
    const urls: string[] = []
    const fetchImpl = vi.fn(async (u: string) => {
      urls.push(u)
      if (u.includes('geocoding')) return new Response(JSON.stringify({ results: [{ latitude: 45.7578, longitude: 4.832, name: 'Lyon' }] }))
      return new Response(JSON.stringify({ hourly: hourly(90) }))
    })
    const db = new CockpitDB(`v44c-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    const alerts = await weatherAlerts([ev('Pique-nique secret'), ev('Cinéma')], 'Lyon', new Date(2026, 11, 16, 8), fetchImpl as unknown as typeof fetch)
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({ eventId: 'Pique-nique secret', what: 'Pluie probable (90 %)' })
    expect(urls.some((u) => u.includes('latitude=45.76&longitude=4.83'))).toBe(true)
    expect(urls.join(' ')).not.toMatch(/secret|Pique/i)
  })
})

describe('V0.44 : rappels par lieu et écran verrouillé', () => {
  const t = (id: string, title: string, tags: string[] = []) => ({ id, title, tags, status: 'active', kind: 'task', importance: 1, urgency: 0, snoozeCount: 0, createdAt: '', updatedAt: '' }) as unknown as Task
  const lists = [{ id: 'c', name: 'Courses', slug: 'courses' }] as List[]
  const items = [{ id: '1', listId: 'c', text: 'Lait', done: false }, { id: '2', listId: 'c', text: 'Pain', done: true }] as ListItem[]
  it('chaque lieu reçoit sa liste et ses tâches', () => {
    const h = hereSnapshot({ tasks: [t('a', 'Acheter des piles', ['courses']), t('b', 'Récupérer le colis Zalando', ['colis']), t('c', 'Prendre le Doliprane', ['pharmacie']), t('d', 'Gonfler les pneus', ['lieu-garage'])], lists, items })
    expect(h.courses).toEqual(['Lait', 'Acheter des piles'])
    expect(h.colis).toEqual(['Récupérer le colis Zalando'])
    expect(h.pharmacie).toEqual(['Prendre le Doliprane'])
    expect(h.garage).toEqual(['Gonfler les pneus'])
    expect(placeKey('Carrefour City')).toBe('courses')
    expect(placeKey('Supermarché')).toBe('courses')
    expect(placeKey('la Poste')).toBe('colis')
    expect(placeKey('Garage')).toBe('garage')
  })
  it('le résumé du widget porte l’heure du prochain rendez-vous et les lieux', () => {
    const now = new Date(2026, 11, 16, 9)
    const s = widgetSnapshot({ tasks: [t('a', 'Acheter des piles', ['courses'])], events: [{ id: 'e', title: 'Dentiste', start: new Date(2026, 11, 16, 14).toISOString(), end: new Date(2026, 11, 16, 15).toISOString() }], inbox: 0, resolutions: [], entries: [], projects: [], lists, items, weather: ['🌧️ Pluie probable (80 %) · Pique-nique'] }, now)
    expect(s.next[0]).toMatchObject({ t: 'Dentiste', at: new Date(2026, 11, 16, 14).toISOString() })
    expect(s.here?.courses).toEqual(['Lait', 'Acheter des piles'])
    expect(s.alerts[0]).toBe('🌧️ Pluie probable (80 %) · Pique-nique')
  })
})

describe('V0.44 : choisir où ça va (Tâche, Agenda, Note)', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v44d-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())
  it('Agenda : la date de la phrase donne un événement, l’Inbox est triée, Annuler la remet', async () => {
    const { routeTo } = await import('./jarvis/dest')
    const inboxId = await A.captureInbox({ kind: 'text', text: 'dîner chez Paul samedi 20h' })
    const r = await routeTo('dîner chez Paul samedi 20h', 'event', { inboxId })
    expect(r.ok).toBe(true)
    const drafts = (await A.getMeta<Array<{ title: string; start: string }>>('calOut')) ?? []
    expect(drafts[0].title).toMatch(/^Dîner chez Paul/)
    expect(new Date(drafts[0].start).getHours()).toBe(20)
    expect((await db.tasks.count())).toBe(0)
    expect((await db.inbox.get(inboxId))?.status).toBe('triaged')
    await r.undo?.()
    expect((await db.inbox.get(inboxId))?.status).toBe('new')
  })
  it('Agenda sans date et sans IA : rien n’est créé, Jarvis demande quand', async () => {
    const { routeTo } = await import('./jarvis/dest')
    const r = await routeTo('dîner chez Paul', 'event')
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/dis-moi quand/)
    expect((await A.getMeta<unknown[]>('calOut')) ?? []).toHaveLength(0)
  })
  it('Tâche et Note : rangées tout de suite, sans « Tâche : »', async () => {
    const { routeTo } = await import('./jarvis/dest')
    expect((await routeTo('Tâche : appeler le garage demain 9h', 'task')).ok).toBe(true)
    const t = (await db.tasks.toArray())[0]
    expect(t.title).toBe('Appeler le garage')
    expect(new Date(t.dueAt!).getDate()).toBe(17)
    const n = await routeTo('Idée : un week-end à Annecy', 'note')
    expect(n.screen).toMatchObject({ kind: 'note' })
  })
})

describe('V0.44 audit : garde-fous', () => {
  it('« Rappel loyer » reste, « Rappel : payer le loyer » est nettoyé', () => {
    expect(stripTaskLabel('Rappel loyer')).toBe('Rappel loyer')
    expect(stripTaskLabel('Rappel dossier')).toBe('Rappel dossier')
    expect(stripTaskLabel('Rappel : payer le loyer')).toBe('payer le loyer')
    expect(stripTaskLabel('Rappel pour appeler Paul')).toBe('appeler Paul')
  })
  it('une adresse n’envoie que la ville ; une panne réseau n’est pas gardée comme « lieu introuvable »', async () => {
    const { placeQuery } = await import('./life/weather')
    expect(placeQuery('12 rue de la Paix, 75002 Paris')).toBe('Paris')
    expect(placeQuery('Parc de la Tête d’Or')).toBe('Parc de la Tête d’Or')
    const db = new CockpitDB(`v44e-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    const down = vi.fn(async () => new Response('', { status: 503 }))
    const ev = { id: 'p', title: 'Pique-nique', start: new Date(2026, 11, 19, 14).toISOString(), end: new Date(2026, 11, 19, 16).toISOString() }
    expect(await weatherAlerts([ev], 'Lyon', new Date(2026, 11, 16, 8), down as unknown as typeof fetch)).toEqual([])
    expect(await A.getMeta('geoCache')).toBeUndefined()
  })
})

describe('V0.44.1 : paquet vers Rappels stable', () => {
  it('une tâche importante et urgente sans date garde la même échéance d’une minute à l’autre', async () => {
    const { selectForExport, buildExportPacket } = await import('../bridge/remindersBridge')
    const t = { id: 'x', kind: 'task', title: 'Déclarer les impôts', status: 'active', importance: 3, urgency: 3, importanceSource: 'user', urgencySource: 'user', snoozeCount: 0, tags: [], createdAt: '2026-12-16T08:00:00.000Z', updatedAt: '2026-12-16T08:00:00.000Z' } as unknown as Task
    const at = (m: number) => new Date(2026, 11, 16, 9, m, 59)
    const body = (now: Date) => buildExportPacket(selectForExport({ tasks: [t], lists: [], listItems: [] }, now), now).split('\n').slice(1).join('\n')
    expect(body(at(1))).toBe(body(at(2)))
  })
})
