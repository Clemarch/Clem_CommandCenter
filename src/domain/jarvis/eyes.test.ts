import { beforeEach, expect, it, vi, afterEach } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import { pastRow } from '../../db/migrations'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { buildAnswerContext } from './answer'
import { LookSession, type Look } from './lookup'
import { nowIso } from '../../lib/ids'
const NOW = new Date(2027, 2, 10, 10, 0)
const at = (d: number, h = 9) => new Date(2027, 2, d, h).toISOString()
beforeEach(async () => {
  const db = new CockpitDB(`aud-${Math.random()}`); A.useDb(db); await seed(db); resetGraphCache()
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
  await A.setMeta('syncUrl', 'https://box.example'); await A.setMeta('syncToken', 'k')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
/** Chaque information de l'app porte une marque unique : Jarvis doit pouvoir la retrouver, seul, en cherchant. */
it('voit tout ce que l’app contient', async () => {
  const db = A.currentDb()
  const pid = await A.createProject({ name: 'Cabane', description: 'descrzz', targetDate: at(28) })
  await A.addProjectStage(pid, { name: 'Etapezz', start: at(12), end: at(14) })
  const stage = (await db.projects.get(pid))!.stages![0].id
  const dep = await A.createTask({ title: 'Acheter clous bloquezz' })
  const t = await A.createTask({ title: 'Poser toiture', details: 'detailzz', projectId: pid, stageId: stage, dueAt: at(20, 15), hardDeadline: at(22, 18), tags: ['tagzz'], recurrence: { mode: 'fixed', every: 3, unit: 'week' }, followUpMin: 17, alarm: true, waitingOn: { who: 'Marczz', since: at(1), kind: 'delegated', nudges: 2 } })
  await A.updateTask(t, { durationMin: 95, dueAt: at(20, 15) })
  await A.breakdownTask(t, [{ title: 'Mesurer souszz' }, { title: 'Couper' }]); await A.setDependency(t, dep)
  await db.attachments.add({ id: 'ph', blob: new Blob(['x']), mime: 'image/jpeg', bytes: 1, name: 'photozz.jpg', createdAt: nowIso() }); await A.updateTask(t, { attachmentIds: ['ph'] })
  const th = await A.createTask({ kind: 'thread', title: 'Apprendre guitare', nudgeEveryDays: 11 }); await A.logThreadSession(th, 'seancezz', new Date(2027, 2, 3))
  const gh = await A.createTask({ title: 'Oubliette fantomezz' }); await db.tasks.update(gh, { status: 'ghost' })
  const del = await A.createTask({ title: 'Poubelle corbeillezz' }); await A.deleteTask(del)
  const dn = await A.createTask({ title: 'Tondre faitezz', projectId: pid }); await A.completeTask(dn, new Date(2027, 2, 8))
  const l = await A.createList('Materiel', pid); await db.lists.update(l, { shareId: 'partagezz' })
  await A.addListItem(l, 'Perceuse', { notes: 'notezz', url: 'https://urlzz.example', summary: 'resumezz', info: { address: 'adrzz', price: 'prixzz', hours: 'horzz' }, kind: 'product' })
  const ck = await A.addListItem(l, 'Marteau cochezz'); await A.toggleListItem(ck)
  const n = await A.saveNote({ title: 'Plan cabane', body: 'corpszz', projectId: pid }); await A.setNoteMeta(n.id, { tags: ['ntagzz'] }); await db.notes.update(n.id, { pinned: true })
  const n2 = await A.saveNote({ title: 'Fournisseur lienzz', body: 'x' }); await db.noteLinks.add({ id: 'k', fromId: n.id, toType: 'note', toId: n2.id, score: 1, reason: 'lié' })
  const r = await A.createResolution({ name: 'Piscine', description: 'rdescr', goal: { n: 13, per: 'month' }, streak: { every: 9, unit: 'day' } }); await A.incrementResolution(r, 1, 'commentzz', undefined, new Date(2027, 2, 7))
  const p2 = await A.createProject({ name: 'Ancien terminezz' }); await A.updateProject(p2, { status: 'done' })
  await A.captureInbox({ kind: 'text', text: 'inboxzz' }); await db.inbox.toCollection().modify((i) => { i.aiPlan = { commands: [], summary: 'propozz', confidence: 0.4, warning: 'alertezz' } })
  await db.events.add({ id: 'f', at: at(9), type: 'focus.session', entityType: 'task', entityId: t, payload: { actual: 47, title: 'Focuszz' } })
  await A.setMeta('focus', { id: 'x', start: at(10, 9), end: at(10, 12), minutes: 180, title: 'Encourszz', allow: ['Appzz'] })
  await A.setMeta('health', { '2027-03-10': { sleepMin: 341, steps: 8437 } })
  await db.past.put(pastRow({ id: 'pe', title: 'Osteopathe passezz', start: at(2, 9), end: at(2, 10), location: 'Lyon' }))
  await A.setMeta('calendar', { at: at(10), events: [{ id: 'e1', title: 'Concert', start: at(12, 20), end: at(12, 22), location: 'lieuzz', notes: 'invitezz', calendar: 'Perso' }] })
  await A.setMeta('calOut', [{ id: 'd1', title: 'Visite', start: at(13, 14), end: at(13, 15), notes: 'evnotezz', status: 'draft' }])
  await A.setMeta('calPushError', 'erreurzz')
  await A.setMeta('mailList:todo', { messages: [{ id: 'm1', acc: 'a', box: 'b', at: at(9), from: 'Banquezz <x@y.z>', sender: 'x@y.z', subject: 'Sujetzz', snippet: 'extraitzz', kind: 'jarvis', cat: 'action', seen: false, state: 'new' }], counts: {}, senders: [], week: {} })
  await A.setMeta('deepWork', { on: true, days: [2], start: '08:15', end: '10:45' })
  await A.setMeta('missions', { missions: [{ title: 'Missionzz', state: 'done' }] })
  const tests: Array<[string, string, string]> = [ // zone, marqueur, mots pour chercher
    ['tâche détails', 'detailzz', 'Poser toiture'], ['tâche heure prévue', '15:00', 'Poser toiture'], ['tâche tag', 'tagzz', 'Poser toiture'], ['tâche étape de projet', 'Etapezz', 'Poser toiture'], ['tâche répétition', 'semaine', 'Poser toiture'], ['tâche relance', '17 min', 'Poser toiture'], ['tâche durée', '95|1 h 35', 'Poser toiture'], ['tâche attend qui', 'Marczz', 'Poser toiture'], ['tâche sous-étapes', 'souszz', 'Poser toiture'], ['tâche bloquée par', 'bloquezz', 'Poser toiture'], ['tâche photo', 'photozz', 'Poser toiture'],
    ['fil séances', 'seancezz', 'Apprendre guitare'], ['fil fréquence', '11 j', 'Apprendre guitare'], ['tâche fantôme', 'fantomezz.{0,80}(archiv|oubli|fant)', 'Oubliette'], ['corbeille', 'corbeille.*corbeillezz', 'Poubelle'], ['tâche faite', 'faitezz', 'Tondre'],
    ['élément notes', 'notezz', 'Materiel'], ['élément lien', 'urlzz', 'Materiel'], ['élément résumé', 'resumezz', 'Materiel'], ['élément adresse', 'adrzz', 'Materiel'], ['élément prix', 'prixzz', 'Materiel'], ['élément coché', 'cochezz', 'Materiel'], ['liste partagée', 'partagée', 'Materiel'], ['projet de la liste', 'Cabane', 'Materiel'],
    ['note texte', 'corpszz', 'Plan cabane'], ['note tag', 'ntagzz', 'Plan cabane'], ['note épinglée', 'pingl', 'Plan cabane'], ['note liée', 'lienzz', 'Plan cabane'],
    ['projet description', 'descrzz', 'Cabane'], ['projet étapes', 'Etapezz', 'Cabane'], ['projet terminé', 'terminezz', 'Ancien terminezz'],
    ['suivi commentaires', 'commentzz', 'Piscine'], ['suivi objectif', '13', 'Piscine'], ['suivi série', '9 jours', 'Piscine'],
    ['Inbox texte', 'inboxzz', 'inboxzz'], ['Inbox proposition', 'propozz', 'inboxzz'], ['Inbox alerte', 'alertezz', 'inboxzz'],
    ['focus passé', 'Focuszz', 'Focuszz'], ['focus en cours', 'Encourszz', 'Encourszz'], ['sommeil', '5 ?h ?41|341', 'sommeil'], ['pas', '8.?437', 'pas marche'], ['rdv passé', 'passezz', 'Osteopathe'], ['événement lieu', 'lieuzz', 'Concert'], ['événement iPhone notes', 'invitezz', 'Concert'], ['événement notes', 'evnotezz', 'Visite'], ['erreur calendrier', 'erreurzz', 'erreur calendrier'],
    ['e-mail objet', 'Sujetzz', 'Sujetzz'], ['e-mail expéditeur', 'Banquezz', 'Banquezz'], ['e-mail extrait', 'extraitzz', 'Banquezz'], ['mission', 'Missionzz', 'mission'], ['deep work', '08:15|8h15', 'plage concentration'],
  ]
  const missing: string[] = []
  for (const [zone, mark, q] of tests) {
    const re = new RegExp(mark, 'i')
    const a = await buildAnswerContext(q, [], NOW)
    const s = new LookSession(a.refs, NOW)
    // La demande est répétée dans le résultat : on l'enlève, elle ferait croire que l'info a été trouvée
    const look = async (l: Look[]) => (await s.run(l)).split('\n').filter((x) => !x.startsWith('{')).join('\n').replace(/(?:Rien|Aucun e-mail) pour « .*? »/g, '')
    let out = await look([{ find: q }])
    const refs = [...out.matchAll(/\b([TNPLDRIEX]\d+) /g)].slice(0, 4).map((m) => m[1])
    if (refs.length) out += await look(refs.map((x) => ({ read: x })))
    out += await look([{ past: '2027-03-01', to: '2027-03-10' }, { mail: '' }])
    out += await new LookSession(a.refs, NOW).run([{ state: true }])
    if (!re.test(out)) missing.push(zone)
  }
  expect(missing).toEqual([])
}, 60_000)
