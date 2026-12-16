import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { OPT_ANSWER, OPT_MAKE_TASK, OPT_YES, quickTaskReply, runJarvis } from './run'
import { getJournal, undoJournalPart } from './journal'
import { addFact, getMemory, parseRemember, removeFact } from './memory'
import { BASE_CASES, benchCost, casesFromHistory, dryRun } from './bench'
import { engineOf, tierOf } from './ai'
import { planPushes, PUSH_DEFAULT } from '../push'
import { attachPdfToNote, detachFromNote, importDocPdf } from '../docPdf'

const NOW = new Date(2026, 11, 8, 10, 0)

describe('V0.23 : Claude, mémoire, revue, réponses rapides, notifications', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v23b-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  /** IA simulée : trois modifications de tâches retrouvées par leur titre. */
  const threeEdits = async () => {
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    const bodies: Array<Record<string, unknown>> = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { messages: Array<{ content: string }> }
      bodies.push(body)
      const all = body.messages.map((m) => m.content).join('\n')
      const ref = (title: string) => all.match(new RegExp(`(T\\d+)=${title}`))?.[1]
      return new Response(JSON.stringify({ content: JSON.stringify({ confidence: 0.5, actions: [
        { type: 'edit', task: ref('Alpha'), importance: 3 },
        { type: 'edit', task: ref('Bravo'), importance: 3 },
        { type: 'edit', task: ref('Charlie'), importance: 3 },
      ] }) }), { status: 200 })
    }))
    return bodies
  }

  it('modèle : Haiku par défaut, Sonnet pour planifier, découper, synthétiser, enchaîner', () => {
    expect(engineOf({ url: 'u', token: 't' }, 'fast', 'commande')).toEqual({ engine: 'auto', tier: 'fast', feature: 'commande' })
    expect(engineOf({ url: 'u', token: 't', engine: 'sonnet' }, 'heavy').engine).toBe('sonnet')
    for (const t of ['organise ma journée', 'replanifie cet après-midi', 'découpe le projet déménagement en étapes', 'et si je décale le devis à lundi ?', 'fais la synthèse de mes notes Thaïlande']) expect(tierOf(t), t).toBe('heavy')
    for (const t of ['appeler maman ce soir', 'ajoute du lait', 'rdv dentiste jeudi 14h']) expect(tierOf(t), t).toBe('fast')
    expect(tierOf('appeler le garage demain')).toBe('fast')
    expect(tierOf('organise ma semaine : déplace toutes les tâches en retard, garde mes matinées libres et préviens-moi des conflits avec les rendez-vous')).toBe('heavy')
    // V0.44 : un contenu joint court reste à Haiku ; un long (plus de 3 000 signes) passe à Sonnet
    expect(tierOf('range ça', 'un court contenu joint')).toBe('fast')
    expect(tierOf('range ça', 'x'.repeat(3001))).toBe('heavy')
  })

  it('mémoire : « retiens que… » est compris, sans doublon, et s’annule', async () => {
    expect(parseRemember('Jarvis, retiens que je préfère être relancé le matin')).toBe('je préfère être relancé le matin')
    const texts = async () => (await getMemory()).map((f) => f.text)
    expect(parseRemember('appeler maman')).toBeNull()
    const r = await runJarvis('retiens que mes voyages commencent par un drapeau', { now: NOW })
    expect(r.ok).toBe(true)
    expect(await texts()).toEqual(['Mes voyages commencent par un drapeau'])
    await addFact('mes voyages commencent par un drapeau')
    expect(await texts()).toHaveLength(1)
    await r.undo!()
    expect(await texts()).toEqual([])
    const u = await addFact('je dis « le bureau » pour le coworking')
    await removeFact(u.fact.at)
    expect(await texts()).toEqual([])
  })

  it('dans la conversation, une phrase floue ne devient pas une tâche : Jarvis demande', async () => {
    const before = await db.tasks.count()
    const r = await runJarvis('le truc de Paul', { fallback: 'ask', now: NOW })
    expect(await db.tasks.count()).toBe(before)
    expect(r.clarify?.options).toEqual([OPT_MAKE_TASK, OPT_ANSWER, 'Non'])
    // « ok » = oui, crée la tâche
    const ok = await runJarvis('ok', { fallback: 'ask', now: NOW })
    expect(ok.ok).toBe(true)
    expect(await db.tasks.count()).toBe(before + 1)
    // Barre du Cockpit : toujours une tâche
    await runJarvis('le machin de Léa', { fallback: 'task', now: NOW })
    expect(await db.tasks.count()).toBe(before + 2)
  })

  it('écran de revue : une case par action, seules les cochées s’appliquent', async () => {
    const ids = await Promise.all(['Alpha', 'Bravo', 'Charlie'].map((t) => A.createTask({ title: t })))
    await threeEdits()
    const p = await runJarvis('donne de l’importance à ces trois tâches', { fallback: 'task', now: NOW })
    expect(p.clarify?.review).toHaveLength(3)
    const q = (await getJournal()).at(-1)!
    expect(q.clarify?.review?.[0]).toMatch(/Alpha/)
    const r = await runJarvis(OPT_YES, { answer: q.id, pick: [0, 2], now: NOW })
    expect(r.ok).toBe(true)
    expect((await db.tasks.get(ids[0]))?.importance).toBe(3)
    expect((await db.tasks.get(ids[1]))?.importance).toBe(0)
    expect((await db.tasks.get(ids[2]))?.importance).toBe(3)
    expect((await getJournal()).at(-1)?.said).toBe('Seulement 2 sur 3')
  })

  it('annuler une seule action d’un lot, puis le reste', async () => {
    const ids = await Promise.all(['Alpha', 'Bravo', 'Charlie'].map((t) => A.createTask({ title: t })))
    await threeEdits()
    await runJarvis('donne de l’importance à ces trois tâches', { fallback: 'task', now: NOW })
    await runJarvis('ok', { now: NOW })
    const e = (await getJournal()).at(-1)!
    expect(e.parts).toHaveLength(3)
    expect((await undoJournalPart(e.id, 1)).ok).toBe(true)
    expect((await db.tasks.get(ids[1]))?.importance).toBe(0)
    expect((await db.tasks.get(ids[0]))?.importance).toBe(3)
    expect((await undoJournalPart(e.id, 1)).ok).toBe(false)
    const { undoJournal } = await import('./journal')
    await undoJournal(e.id)
    expect((await db.tasks.get(ids[0]))?.importance).toBe(0)
    expect((await db.tasks.get(ids[2]))?.importance).toBe(0)
  })

  it('réponses rapides : Fait, Demain, Plus tard, journalisées et annulables', async () => {
    const id = await A.createTask({ title: 'Payer la cantine', dueAt: NOW.toISOString() })
    const r = await quickTaskReply(id, 'Payer la cantine', 'tomorrow')
    expect(r.ok).toBe(true)
    expect(new Date((await db.tasks.get(id))!.dueAt!).getDate()).toBe(9)
    const d = await quickTaskReply(id, 'Payer la cantine', 'done')
    expect((await db.tasks.get(id))?.status).toBe('done')
    expect((await getJournal()).at(-1)?.said).toBe('Fait : Payer la cantine')
    await d.undo!()
    expect((await db.tasks.get(id))?.status).toBe('active')
  })

  it('banc d’essai : à blanc, rien n’est créé ; tes phrases réussies deviennent des cas', async () => {
    const before = await db.tasks.count()
    expect((await dryRun('ok', null, NOW)).kinds).toEqual(['short'])
    expect((await dryRun('qu’est-ce que j’ai demain ?', null, NOW)).kinds).toEqual(['question'])
    expect((await dryRun('ajoute du lait aux courses', null, NOW)).kinds).toEqual(['listAdd'])
    expect(await db.tasks.count()).toBe(before)
    await runJarvis('ajoute du pain aux courses', { now: NOW })
    const mine = await casesFromHistory()
    expect(mine[0]).toMatchObject({ said: 'ajoute du pain aux courses', expect: ['listAdd'], mine: true })
    expect(BASE_CASES.length).toBeGreaterThanOrEqual(20)
    expect(benchCost('sonnet', 10)).toBeGreaterThan(benchCost('auto', 10))
  })

  it('PDF : jamais envoyé à l’IA, joint à une nouvelle note ou à une note existante, retirable et annulable', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const pdf = new Blob(['%PDF-1.7 …'], { type: 'application/pdf' })
    const r = await importDocPdf(pdf, 'facture_edf_novembre.pdf')
    expect(r.ok).toBe(true)
    const n = await db.notes.get(r.noteId!)
    expect(n?.title).toBe('facture edf novembre')
    expect(n?.attachmentIds).toHaveLength(1)
    expect((await db.attachments.get(n!.attachmentIds[0]))?.name).toBe('facture_edf_novembre.pdf')
    expect(fetchSpy).not.toHaveBeenCalled()
    await r.undo!()
    expect(await db.notes.get(r.noteId!)).toBeUndefined()
    expect(await db.attachments.count()).toBe(0)
    const note = await A.saveNote({ title: 'Voyage', body: 'Billets' })
    const a = await attachPdfToNote(note.id, pdf, 'billet.pdf')
    const id = (await db.notes.get(note.id))!.attachmentIds[0]
    expect(id).toBeTruthy()
    const d = await detachFromNote(note.id, id)
    expect((await db.notes.get(note.id))!.attachmentIds).toEqual([])
    await d.undo()
    expect((await db.notes.get(note.id))!.attachmentIds).toEqual([id])
    await a.undo()
    expect((await db.notes.get(note.id))!.attachmentIds).toEqual([])
  })

  it('notifications : briefing 1 h avant, digest matin et soir, imprévu 30 min avant', () => {
    const ev = { id: 'e1', title: 'Dentiste', start: new Date(2026, 11, 8, 15, 0).toISOString(), end: new Date(2026, 11, 8, 16, 0).toISOString() }
    const items = planPushes({
      events: [ev, { id: 'deep:1', title: 'Deep work', start: ev.start, end: ev.end }], tasks: [],
      briefing: (e) => `Briefing ${e.title}`, digest: (k) => (k === 'morning' ? 'Priorités…' : 'Fait aujourd’hui…'),
      conflicts: () => [{ taskId: 't1', title: 'Appeler Paul', from: new Date(2026, 11, 8, 15, 0), why: 'rendez-vous' }],
    }, { ...PUSH_DEFAULT, on: true }, NOW)
    expect(items.map((i) => i.id)).toEqual([
      'brief:e1@' + ev.start,
      'clash:t1@' + new Date(2026, 11, 8, 15, 0).toISOString(),
      `digest:evening:${new Date(2026, 11, 8).toDateString()}`,
      `digest:morning:${new Date(2026, 11, 9).toDateString()}`,
      `digest:evening:${new Date(2026, 11, 9).toDateString()}`,
    ])
    expect(items[0]).toMatchObject({ title: 'Dans 1 h : Dentiste', at: new Date(2026, 11, 8, 14, 0).toISOString() })
    expect(planPushes({ events: [ev], tasks: [], briefing: () => '', digest: () => '', conflicts: () => [] }, { ...PUSH_DEFAULT, on: true, digest: false, briefing: false }, NOW)).toEqual([])
  })
})
