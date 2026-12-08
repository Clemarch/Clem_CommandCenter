import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import type { Task } from '../../db/types'
import { answerQuestion, detectIntent, isQuestion, isQuestionFor, parseAnswerReply, buildAnswerContext } from './answer'
import { estimateMinutes, findSlot, planDay, weekReview } from '../rules/plan'
import { resetGraphCache } from '../network'

const NOW = new Date(2026, 11, 7, 10, 0) // lundi 7 déc. 2026 10:00
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()

describe('Jarvis répond : reconnaître une question', () => {
  it('questions et commandes', () => {
    expect(isQuestion('j’ai quoi demain ?')).toBe(true)
    expect(isQuestion('Jarvis, qu’est-ce qui est en retard')).toBe(true)
    expect(isQuestion('plan de ma journée')).toBe(true)
    expect(isQuestion('trouve-moi 1h demain')).toBe(true)
    expect(isQuestion('ajoute du lait aux courses')).toBe(false)
    expect(isQuestion('appeler le plombier demain 18h')).toBe(false)
  })

  it('intentions locales', () => {
    expect(detectIntent('j’ai quoi demain ?', NOW)).toMatchObject({ kind: 'agenda' })
    expect((detectIntent('j’ai quoi demain ?', NOW) as { day: Date }).day.getDate()).toBe(8)
    expect(detectIntent('qu’est-ce que j’ai aujourd’hui', NOW)).toMatchObject({ kind: 'agenda' })
    expect(detectIntent('qu’est-ce qui est en retard ?', NOW)).toEqual({ kind: 'late' })
    expect(detectIntent('organise ma journée', NOW)).toMatchObject({ kind: 'plan' })
    expect(detectIntent('fais-moi un plan pour demain', NOW)).toMatchObject({ kind: 'plan' })
    expect(detectIntent('trouve-moi 1h30 demain pour le dossier CAF', NOW)).toMatchObject({ kind: 'slot', minutes: 90, title: 'le dossier CAF' })
    expect(detectIntent('trouve moi une heure', NOW)).toMatchObject({ kind: 'slot', minutes: 60 })
    expect(detectIntent('trouve-moi 30 min', NOW)).toMatchObject({ kind: 'slot', minutes: 30 })
    expect(detectIntent('bilan de la semaine', NOW)).toEqual({ kind: 'review' })
    expect(detectIntent('où j’en suis au sport ?', NOW)).toEqual({ kind: 'resolution', q: 'sport' })
    expect(detectIntent('où en est le projet roadtrip ?', NOW)).toEqual({ kind: 'project', q: 'roadtrip' })
    expect(detectIntent('qu’est-ce que j’ai sur le Vietnam ?', NOW)).toEqual({ kind: 'about', q: 'vietnam' })
    expect(detectIntent('par quoi je commence ?', NOW)).toEqual({ kind: 'focus' })
    expect(detectIntent('pourquoi le ciel est bleu ?', NOW)).toBeNull()
  })
})

let seq = 0
const task = (p: Partial<Task> = {}): Task => ({
  id: `t${++seq}`, kind: 'task', title: 'Test', status: 'active', importance: 1, importanceSource: 'rule',
  urgency: 1, urgencySource: 'rule', snoozeCount: 0, tags: [], createdAt: at(1, 9), updatedAt: at(1, 9), ...p,
})

describe('plan du jour et créneaux', () => {
  it('place le focus dans les trous, sans chevaucher les rendez-vous', () => {
    const tasks = [
      task({ id: 'rdv', title: 'Dentiste', dueAt: at(7, 11) }),
      task({ id: 'imp', title: 'Déclarer les impôts', importance: 3, urgency: 2, hardDeadline: at(8, 18) }),
      task({ id: 'call', title: 'Appeler la banque', dueAt: at(7, 9), importance: 2 }),
      task({ id: 'fil', title: 'Trier les photos', kind: 'thread', nudgeEveryDays: 3 }),
      task({ id: 'later', title: 'Plus tard', dueAt: at(12, 9) }),
    ]
    const p = planDay(tasks, NOW)
    const ids = p.blocks.map((b) => b.taskId)
    expect(ids).toContain('imp')
    expect(ids).toContain('call')
    expect(ids).not.toContain('rdv')
    expect(ids).not.toContain('later')
    for (const b of p.blocks) {
      expect(b.start.getTime()).toBeGreaterThanOrEqual(NOW.getTime())
      const overlapsRdv = b.start < new Date(at(7, 11, 30)) && b.end > new Date(at(7, 11))
      expect(overlapsRdv).toBe(false)
    }
    // Pas de chevauchement entre blocs
    for (let i = 1; i < p.blocks.length; i++) expect(p.blocks[i].start >= p.blocks[i - 1].end).toBe(true)
  })

  it('agenda du calendrier : bloque le temps, le plan l’évite, la journée entière est à part', () => {
    const events = [
      { id: 'e1', title: 'Réunion', start: at(7, 10), end: at(7, 12), location: 'Bureau' },
      { id: 'e2', title: 'Férié', start: at(7, 0), end: at(8, 0), allDay: true },
      { id: 'e3', title: 'Demain', start: at(8, 10), end: at(8, 11) },
    ]
    const tasks = [task({ id: 'imp', title: 'Dossier', importance: 3, urgency: 2, hardDeadline: at(8, 18) })]
    const p = planDay(tasks, NOW, { events })
    expect(p.blocks[0].start.getHours()).toBe(12)
    const s = findSlot([], NOW, 60, undefined, { events })
    expect(s!.start.getHours()).toBe(12)
  })

  it('estime la durée (tag, type, verbe)', () => {
    expect(estimateMinutes({ kind: 'task', importance: 0, tags: ['2h'], title: 'x' })).toBe(120)
    expect(estimateMinutes({ kind: 'thread', importance: 0, tags: [], title: 'x' })).toBe(45)
    expect(estimateMinutes({ kind: 'task', importance: 3, tags: [], title: 'Appeler maman' })).toBe(15)
    expect(estimateMinutes({ kind: 'task', importance: 3, tags: [], title: 'Dossier' })).toBe(60)
  })

  it('trouve 1 h : aujourd’hui, ou demain si la journée est pleine', () => {
    expect(findSlot([], NOW, 60)!.start.getHours()).toBe(10)
    const full = Array.from({ length: 20 }, (_, i) => task({ title: `rdv ${i}`, dueAt: at(7, 10 + Math.floor(i / 2), (i % 2) * 30 + 1) }))
    const s = findSlot(full, NOW, 60)!
    expect(s.start.getDate()).toBe(8)
    expect(s.start.getHours()).toBe(8)
    expect(findSlot([], NOW, 60, new Date(2026, 11, 9))!.start.getDate()).toBe(9)
  })

  it('revue de la semaine', () => {
    const w = weekReview({
      tasks: [task({ status: 'done', completedAt: at(5, 10), projectId: 'p' }), task({ snoozeCount: 4, lastSnoozedAt: at(6, 10), title: 'Glisse' }), task({ hardDeadline: at(10, 18), title: 'Impôts' })],
      projects: [{ id: 'p', name: 'Maison', status: 'active', description: '', order: 0, createdAt: at(1, 9), updatedAt: at(1, 9) }],
      resolutions: [{ id: 'r', name: 'Sport', slug: 'sport', description: '', order: 0, createdAt: at(1, 9), updatedAt: at(1, 9) }],
      entries: [{ id: 'e', resolutionId: 'r', at: at(6, 9), delta: 1 }],
    }, NOW)
    expect(w.done).toHaveLength(1)
    expect(w.byProject).toEqual([{ name: 'Maison', count: 1 }])
    expect(w.progress).toEqual([{ name: 'Sport', n: 1 }])
    expect(w.slipped.map((t) => t.title)).toEqual(['Glisse'])
    expect(w.next.map((t) => t.title)).toEqual(['Impôts'])
    expect(w.headline).toMatch(/1 tâche faite · Sport \+1/)
  })
})

describe('Jarvis répond : dans l’app', () => {
  let db: CockpitDB
  let reply: unknown
  let calls: Array<{ url: string; body: { messages: Array<{ role: string; content: string }> } }>
  beforeEach(async () => {
    db = new CockpitDB(`answer-${Math.random()}`)
    A.useDb(db)
    resetGraphCache()
    await seed(db)
    calls = []
    reply = null
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(init.body as string) })
      return new Response(JSON.stringify({ content: JSON.stringify(reply) }), { status: 200 })
    }))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('« j’ai quoi demain ? » : réponse locale, sans réseau, avec les tâches', async () => {
    await A.createTask({ title: 'Mettre les lentilles', dueAt: at(8, 8, 30) })
    await A.createTask({ title: 'Courir', dueAt: at(9, 8, 30) })
    const r = await answerQuestion('j’ai quoi demain ?', { now: NOW })
    expect(r.intent).toBe('agenda')
    expect(r.items.map((i) => i.label)).toEqual(['Mettre les lentilles'])
    expect(r.text).toMatch(/^Demain : 1 chose/)
    expect(calls).toHaveLength(0)
  })

  it('plan du jour : « Appliquer » donne une heure à chaque tâche, Annuler remet tout', async () => {
    const id = await A.createTask({ title: 'Déclarer les impôts', importance: 3, hardDeadline: at(8, 18) })
    const r = await answerQuestion('organise ma journée', { now: NOW })
    expect(r.intent).toBe('plan')
    expect(r.text).toContain('Déclarer les impôts')
    const res = await r.actions[0].run()
    expect(res.ok).toBe(true)
    const t = await db.tasks.get(id)
    expect(new Date(t!.dueAt!).getDate()).toBe(7)
    await res.undo!()
    expect((await db.tasks.get(id))!.dueAt).toBeUndefined()
  })

  it('« trouve-moi 1h demain pour le dossier » : crée la tâche au bon créneau', async () => {
    const r = await answerQuestion('trouve-moi 1h demain pour préparer le dossier', { now: NOW })
    expect(r.text).toMatch(/^Libre demain 8h–9h/)
    const res = await r.actions[0].run()
    const t = (await db.tasks.toArray())[0]
    expect(t.title).toBe("Préparer le dossier")
    expect(new Date(t.dueAt!).getHours()).toBe(8)
    expect(t.tags).toContain('60min')
    await res.undo!()
    expect(await db.tasks.count()).toBe(0)
  })

  it('où j’en suis au sport', async () => {
    const sport = (await db.resolutions.where('slug').equals('sport').first())!
    await A.incrementResolution(sport.id, 1, 'escalade', undefined, new Date(2026, 11, 6, 18))
    const r = await answerQuestion('où j’en suis au sport ?', { now: NOW })
    expect(r.intent).toBe('resolution')
    expect(r.text).toMatch(/Sport : 0 cette semaine, 1 ce mois-ci/)
    expect(r.text).toContain('escalade')
  })

  it('question ouverte : l’IA reçoit les objets liés (notes comprises) et propose des actions', async () => {
    await db.meta.put({ key: 'syncUrl', value: 'https://box.example' })
    await db.meta.put({ key: 'syncToken', value: 'k' })
    const tid = await A.createTask({ title: 'Demander le visa Vietnam', importance: 2 })
    await A.saveNote({ title: 'Voyage Vietnam', body: 'Visa électronique : 3 semaines de délai. Hanoï puis Halong.' })
    await A.createTask({ title: 'Appeler le plombier' })
    const actx = await buildAnswerContext('comment je prépare le Vietnam ?', [], NOW)
    const T = Object.entries(Object.fromEntries(actx.nodes)).find(([, v]) => v.id === tid)![0]
    const N = [...actx.nodes].find(([, v]) => v.type === 'note')![0]
    reply = { answer: `Commence par ${T} : ta note ${N} dit 3 semaines de délai.`, refs: [T, N], actions: [{ type: 'edit', task: T, urgency: 2 }] }
    const r = await answerQuestion('comment je prépare le Vietnam ?', { now: NOW })
    expect(r.ai).toBe(true)
    expect(r.text).toBe('Commence par « Demander le visa Vietnam » : ta note « Voyage Vietnam » dit 3 semaines de délai.')
    expect(r.items.map((i) => i.type).sort()).toEqual(['note', 'task'])
    const sent = calls[0].body.messages[1].content
    expect(sent).toContain('Visa électronique')
    expect(sent).not.toContain('plombier » :') // pas dans les objets détaillés
    // Rien n'est appliqué sans « Appliquer »
    expect((await db.tasks.get(tid))!.urgency).not.toBe(2)
    const res = await r.actions[0].run()
    expect(res.ok).toBe(true)
    expect((await db.tasks.get(tid))!.urgency).toBe(2)
  })

  it('notes non partagées si le réglage est coupé', async () => {
    await db.meta.put({ key: 'aiReadNotes', value: false })
    await A.saveNote({ title: 'Secret Vietnam', body: 'code 1234' })
    const actx = await buildAnswerContext('Vietnam ?', [], NOW)
    expect(actx.text).not.toContain('code 1234')
    expect(actx.text).toContain('pas partagées')
  })

  it('réponse IA : texte brut accepté, identifiants inconnus laissés', () => {
    const actx = { text: '', refs: { L: [], I: [], R: [], P: [], T: [], N: [], E: [] }, nodes: new Map() }
    expect(parseAnswerReply('Bonjour', actx, NOW).text).toBe('Bonjour')
    expect(parseAnswerReply('{"answer":"Voir T9","refs":["T9"],"actions":[{"type":"complete","task":"T9"}]}', actx, NOW)).toEqual({ text: 'Voir T9', items: [], commands: [] })
  })

  it('question dictée à Siri : gardée pour la discussion, pas transformée en tâche', async () => {
    const { runPendingJarvisInbox } = await import('./run')
    await A.captureInbox({ kind: 'text', text: 'Jarvis j’ai quoi demain' })
    const rs = await runPendingJarvisInbox()
    expect(rs).toHaveLength(1)
    expect(rs[0].question).toBe("j'ai quoi demain")
    expect(await db.tasks.count()).toBe(0)
    expect((await db.inbox.toArray())[0].status).toBe('triaged')
  })

  it('sans IA : la barre distingue question et commande', async () => {
    expect(await isQuestionFor('ajoute du lait aux courses', NOW)).toBe(false)
    expect(await isQuestionFor('j’ai quoi demain', NOW)).toBe(true)
    expect(await isQuestionFor('est-ce que tu peux ajouter du lait aux courses', NOW)).toBe(false)
    const r = await answerQuestion('pourquoi le ciel est bleu ?', { now: NOW })
    expect(r.intent).toBe('none')
  })
})
