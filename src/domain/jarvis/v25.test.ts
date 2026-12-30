import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { importDocPdf } from '../docPdf'
import { resetGraphCache } from '../network'
import { OPT_FIX, OPT_KEEP, OPT_YES, aiOutcome, runJarvis } from './run'
import { getJournal, type JournalEntry } from './journal'
import { noteContent, setPdfReader } from './noteText'
import { gatherContext, READ_RE, threadObjects } from './context'
import { buildContext, MAX_ACTIONS, parseAiReply } from './ai'
import { buildAnswerContext } from './answer'
import { findLink, pageAsContent } from './link'

const NOW = new Date(2026, 11, 12, 10, 0)
const ITI = `Itinéraire Finlande 2027
12/01 Arrivée à Helsinki, hôtel Chinatown
14/01 Train de nuit Helsinki → Vanha Rauma
15/01 – 18/01 Vanha Rauma (temples, cours de cuisine)
19/01 Bus Vanha Rauma → Oulu`

/** IA simulée : chaque appel reçoit sa réponse ; les corps envoyés sont gardés pour les vérifier. */
function fakeAi(answers: Array<(sent: string) => unknown>, pages: Record<string, unknown> = {}) {
  const sent: Array<{ url: string; body: Record<string, unknown>; all: string }> = []
  let i = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    const all = Array.isArray(body.messages) ? (body.messages as Array<{ content: string }>).map((m) => m.content).join('\n') : ''
    sent.push({ url, body, all })
    if (url.endsWith('/read')) {
      const p = pages[String(body.url)]
      return p ? new Response(JSON.stringify(p), { status: 200 }) : new Response('illisible', { status: 422 })
    }
    const make = answers[Math.min(i++, answers.length - 1)]
    return new Response(JSON.stringify({ content: JSON.stringify(make(all)) }), { status: 200 })
  }))
  return sent
}
const ref = (all: string, kind: string, label: string) => all.match(new RegExp(`(${kind}\\d+)(?:=| [a-zé]+ « )${label}`))?.[1]

describe('V0.25 : Jarvis lit tout, se souvient, relève les incohérences, lit PDF et liens', () => {
  let db: CockpitDB
  let reads = 0
  beforeEach(async () => {
    db = new CockpitDB(`v25-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
    reads = 0
    setPdfReader(async () => { reads++; return ITI.replace(/\n/, '\n\f') })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); setPdfReader(null) })

  const finland = async () => {
    const pid = await A.createProject({ name: 'Voyage Finlande', emoji: '🇹🇭', startDate: '2027-01-12', targetDate: '2027-01-30', description: 'Helsinki, Vanha Rauma, Oulu, puis les îles' })
    const pdf = new Blob(['%PDF-1.4'], { type: 'application/pdf' })
    const note = await importDocPdf(pdf, 'Itinéraire Finlande.pdf')
    await A.saveNote({ id: note.noteId, title: 'Itinéraire Finlande', body: '', projectId: pid, attachmentIds: (await db.notes.get(note.noteId!))!.attachmentIds })
    resetGraphCache()
    return { pid, noteId: note.noteId! }
  }

  it('lecture d’une note : le texte de son PDF est extrait une fois, puis gardé', async () => {
    const { noteId } = await finland()
    const n = (await db.notes.get(noteId))!
    expect(n.body).toBe('')
    const c = await noteContent(n)
    expect(c).toContain('[PDF joint « Itinéraire Finlande.pdf »]')
    expect(c).toContain('Train de nuit Helsinki → Vanha Rauma')
    await noteContent(n)
    expect(reads).toBe(1)
    expect((await db.attachments.get(n.attachmentIds[0]))!.text).toContain('Vanha Rauma')
    // Un PDF importé avec son texte (Capture, conversation) n'est jamais relu
    const r = await importDocPdf(new Blob(['x'], { type: 'application/pdf' }), 'Billet.pdf', 'Vol AF901')
    expect(await noteContent((await db.notes.get(r.noteId!))!)).toContain('Vol AF901')
    expect(reads).toBe(1)
  })

  it('contexte total sans « @ » : la note nommée est trouvée et lue en entier, le projet a sa fiche', async () => {
    await finland()
    expect(READ_RE.test('crée les événements de mon itinéraire')).toBe(true)
    expect(READ_RE.test('appeler maman')).toBe(false)
    const t = await gatherContext('crée les événements de mon itinéraire Finlande', { now: NOW })
    const note = t.related.find((o) => o.type === 'note')!
    expect(note.label).toBe('Itinéraire Finlande')
    expect(note.detail).toContain('lue en entier')
    expect(note.content).toContain('19/01 Bus Vanha Rauma → Oulu')
    expect(t.projects.join('\n')).toMatch(/« Voyage Finlande » 🇹🇭 \(en cours|« Voyage Finlande » 🇹🇭 \(idée/)
    expect(t.projects.join('\n')).toContain('Helsinki, Vanha Rauma, Oulu')
    // Sans demande de lecture : un extrait seulement (contexte compact)
    const light = await gatherContext('Finlande', { now: NOW })
    expect(light.related.find((o) => o.type === 'note')!.content!.length).toBeLessThanOrEqual(221)
  })

  it('mémoire de la conversation : les objets touchés ou cités récemment passent en tête (★)', async () => {
    const id = await A.createTask({ title: 'Réserver le bateau' })
    const journal: JournalEntry[] = [
      { id: 'a', at: NOW.toISOString(), said: 'réserver le bateau demain', kind: 'command', reply: 'ok', ok: true, touched: { type: 'task', id, title: 'Réserver le bateau', created: true } },
    ]
    expect(threadObjects(journal)).toEqual([{ type: 'task', id, label: 'Réserver le bateau' }])
    const t = await gatherContext('mets-la en urgent', { journal, now: NOW })
    expect(t.related[0]).toMatchObject({ type: 'task', id, thread: true })
    const ctx = { lists: [], listItems: [], resolutions: [], projects: [], tasks: [], total: t }
    expect(buildContext(ctx).text).toMatch(/★ T1 tâche « Réserver le bateau »/)
  })

  it('PDF → calendrier + tâches : Jarvis lit l’itinéraire, propose les étapes à cocher, signale ses doutes', async () => {
    const { pid } = await finland()
    const sent = fakeAi([(all) => {
      const P = ref(all, 'P', 'Voyage Finlande')
      return {
        confidence: 0.85,
        doubts: ['L’année n’est pas écrite sur toutes les dates : j’ai pris 2027.'],
        actions: [
          { type: 'event', title: '📍 Helsinki', start: '2027-01-12T00:00', end: '2027-01-14T00:00', allDay: true },
          { type: 'event', title: 'Train de nuit Helsinki → Vanha Rauma', start: '2027-01-14T19:00' },
          { type: 'event', title: '📍 Vanha Rauma', start: '2027-01-15T00:00', end: '2027-01-19T00:00', allDay: true },
          { type: 'task', title: 'Acheter le billet de train Helsinki → Vanha Rauma', deadline: '2027-01-07T12:00', project: P, importance: 2, urgency: 1 },
          { type: 'task', title: 'Réserver le bus Vanha Rauma → Oulu', deadline: '2027-01-15T12:00', project: P, importance: 2, urgency: 1 },
        ],
      }
    }])
    const r = await runJarvis('crée les événements et les tâches de mon itinéraire Finlande', { now: NOW, fallback: 'ask' })
    // Le PDF a bien été lu et envoyé (sans « @ », sans ouvrir la note)
    expect(sent[0].all).toContain('Train de nuit Helsinki → Vanha Rauma')
    expect(sent[0].all).toContain('ESPRIT CRITIQUE')
    // 5 actions : proposées, à cocher, jamais appliquées d'office
    expect(r.ok).toBe(false)
    expect(r.clarify?.review).toHaveLength(5)
    expect(r.message).toContain('À vérifier :\n– L’année n’est pas écrite')
    expect(r.clarify?.review?.[0]).toBe('Agenda : 📍 Helsinki (12/01 → 14/01)')
    expect(await db.tasks.filter((t) => t.projectId === pid).count()).toBe(0)
    const ok = await runJarvis(OPT_YES, { now: NOW, answer: r.journalId })
    expect(ok.ok).toBe(true)
    const tasks = await db.tasks.filter((t) => t.projectId === pid && !t.deletedAt).toArray()
    expect(tasks.map((t) => t.title).sort()).toEqual(['Acheter le billet de train Helsinki → Vanha Rauma', 'Réserver le bus Vanha Rauma → Oulu'])
    expect(ok.parts).toHaveLength(5)
    await ok.undo!()
    expect(await db.tasks.filter((t) => t.projectId === pid && !t.deletedAt).count()).toBe(0)
  })

  it('PDF joint dans la conversation : son texte part avec la demande et il est gardé dans une note', async () => {
    const sent = fakeAi([() => ({ confidence: 0.9, say: 'C’est ton billet de retour.', actions: [{ type: 'event', title: 'Vol Helsinki → Paris (FI930)', start: '2027-01-30T23:45' }] })])
    const note = await importDocPdf(new Blob(['x'], { type: 'application/pdf' }), 'Billet retour.pdf', 'FI930 HEL-CDG 30 JAN 2027 23:45')
    const r = await runJarvis('ajoute ça', { now: NOW, fallback: 'ask', attached: { kind: 'pdf', label: 'PDF « Billet retour »', text: 'FI930 HEL-CDG 30 JAN 2027 23:45', noteId: note.noteId } })
    expect(sent[0].all).toContain('Contenu partagé')
    expect(sent[0].all).toContain('FI930 HEL-CDG')
    expect(r.ok).toBe(true)
    expect(r.message).toMatch(/^C’est ton billet de retour\.\n/)
    const j = (await getJournal()).at(-1)!
    expect(j.attached).toEqual({ kind: 'pdf', label: 'PDF « Billet retour »', noteId: note.noteId })
  })

  it('esprit critique : un train pour Shanghai pendant le voyage en Finlande n’est pas exécuté tel quel', async () => {
    await finland()
    fakeAi([(all) => ({
      confidence: 0.55,
      warning: 'Le 16/01, tu es à Vanha Rauma (voyage Finlande) : Shanghai est en Chine, hors de l’itinéraire.',
      actions: [{ type: 'task', title: 'Réserver le train Vanha Rauma → Helsinki', project: ref(all, 'P', 'Voyage Finlande') }],
      alt: { confidence: 0.3, actions: [{ type: 'task', title: 'Réserver un train pour Shanghai' }] },
    })])
    const r = await runJarvis('réserve-moi un train pour Shanghai le 16 janvier', { now: NOW, fallback: 'ask' })
    expect(r.ok).toBe(false)
    expect(r.warning).toContain('Shanghai est en Chine')
    expect(r.clarify?.options).toEqual([OPT_FIX, OPT_KEEP, 'Aucune'])
    expect(await db.tasks.filter((t) => /train/i.test(t.title)).count()).toBe(0)
    const j = (await getJournal()).at(-1)!
    expect(j.warning).toContain('hors de l’itinéraire')
    // « Garder ma demande » applique la version telle quelle ; « Corriger » l'autre
    const keep = await runJarvis(OPT_KEEP, { now: NOW, answer: r.journalId })
    expect(keep.ok).toBe(true)
    expect(await db.tasks.filter((t) => t.title === 'Réserver un train pour Shanghai').count()).toBe(1)
  })

  it('lecteur de liens : la page Instagram est lue par la boîte aux lettres, puis exploitée', async () => {
    const url = 'https://www.instagram.com/p/C9xYz_12/'
    const sent = fakeAi([(all) => ({ confidence: 0.9, actions: [{ type: 'note', title: 'Lohi Keitto Iso Anna (Vanha Rauma)', body: '@contenu', project: ref(all, 'P', 'Voyage Finlande') }] })], {
      [url]: { url, kind: 'instagram', title: 'Publication de @voyage.exemple', site: 'Instagram', text: 'Meilleur lohi keitto de Vanha Rauma : Lohi Keitto Iso Anna, ouvert 8h–15h, fermé le lundi.' },
    })
    await finland()
    expect(findLink(`garde ça pour la Finlande ${url}.`)).toBe(url)
    const r = await runJarvis(`garde ça pour la Finlande ${url}`, { now: NOW, fallback: 'ask' })
    expect(sent[0].url).toBe('https://box.example/read')
    expect(sent[1].all).toContain('[Publication Instagram : https://www.instagram.com/p/C9xYz_12/]')
    expect(sent[1].all).toContain('fermé le lundi')
    expect(r.ok).toBe(true)
    const n = await db.notes.filter((x) => x.title === 'Lohi Keitto Iso Anna (Vanha Rauma)').first()
    expect(n?.projectId).toBeTruthy()
    expect((await getJournal()).at(-1)!.attached).toMatchObject({ kind: 'url', url })
    expect(pageAsContent({ url, kind: 'web', title: 'T', text: 'corps', description: 'desc' })).toBe(`[Page web : ${url}]\nTitre : T\nDescription : desc\ncorps`)
  })

  it('lien illisible : la demande continue sans lui (rien n’est perdu)', async () => {
    const sent = fakeAi([() => ({ confidence: 0.9, actions: [{ type: 'task', title: 'Regarder le site du ferry' }] })])
    const r = await runJarvis('regarder le site du ferry https://ferry.example/horaires demain', { now: NOW, fallback: 'ask' })
    expect(sent[0].url).toBe('https://box.example/read')
    expect(r.ok).toBe(true)
  })

  it('réponse de l’IA : alerte, doutes, réponse et jusqu’à 30 actions', () => {
    const refs = { L: [], I: [], R: [], P: [], T: [], N: [], E: [] }
    const many = Array.from({ length: 40 }, (_, i) => ({ type: 'task', title: `Tâche ${i}` }))
    const p = parseAiReply(JSON.stringify({ confidence: 0.9, actions: many, warning: ' Doublon ', doubts: ['a', 3, ''], say: 'Voilà' }), refs, NOW)
    expect(p.commands).toHaveLength(MAX_ACTIONS)
    expect(p.warning).toBe('Doublon')
    expect(p.confidence).toBe(0.6)
    expect(p.doubts).toEqual(['a'])
    expect(p.say).toBe('Voilà')
    // Une simple réponse, sans action : elle s'affiche, rien n'est créé
    const say = aiOutcome({ commands: [], confidence: 0.9, summary: '', dropped: 0, say: 'Ton vol part à 23h45.' })
    expect(say).toMatchObject({ ok: true, message: 'Ton vol part à 23h45.' })
    expect(aiOutcome({ commands: [], confidence: 0.5, summary: '', dropped: 0, warning: 'Ce rendez-vous existe déjà' })?.message).toBe('⚠️ Ce rendez-vous existe déjà')
  })

  it('réglage « l’IA peut lire mes notes » coupé : titres seulement, jamais le contenu ni le PDF', async () => {
    await finland()
    await A.setMeta('aiReadNotes', false)
    const t = await gatherContext('crée les événements de mon itinéraire Finlande', { now: NOW })
    const note = t.related.find((o) => o.type === 'note')!
    expect(note.label).toBe('Itinéraire Finlande')
    expect(note.content).toBeUndefined()
    expect(reads).toBe(0)
  })

  it('questions : la note PDF est lue en entier et ses identifiants restent cohérents', async () => {
    const { noteId } = await finland()
    const actx = await buildAnswerContext('qu’est-ce que je fais à Vanha Rauma ?', [], NOW)
    expect(actx.text).toContain('15/01 – 18/01 Vanha Rauma (temples, cours de cuisine)')
    const N = [...actx.nodes].find(([, v]) => v.id === noteId)?.[0]
    expect(N).toMatch(/^N\d+$/)
    expect(actx.text).toContain(`${N} note « Itinéraire Finlande »`)
  })
})
