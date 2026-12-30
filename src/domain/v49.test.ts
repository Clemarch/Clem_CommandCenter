import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { resetGraphCache } from './network'
import { runJarvis } from './jarvis/run'
import { answerQuestion, isQuestionFor } from './jarvis/answer'
import { afterNudge, nudgeMessage, parseWaiting, waitingLabel } from './waiting'
import { debriefPrefix, isDebrief, isMeetingLike, localDebriefNote, toDebrief } from './debrief'
import { parseSlotAsk, proposeSlots, slotsMessage } from './slots'
import { planPushes, PUSH_DEFAULT } from './push'
import { isWaitingTask } from './situation'
import { wantsMeeting } from './mailReply'

// Lundi 21 décembre 2026, 15 h
const NOW = new Date(2026, 11, 21, 15, 0)
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()

function fakeAi(plan: unknown) {
  const sent: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { messages?: Array<{ content: string }> }
    sent.push((body.messages ?? []).map((m) => m.content).join('\n'))
    return new Response(JSON.stringify({ content: JSON.stringify(plan) }), { status: 200 })
  }))
  return sent
}

describe('V0.49 : délégation suivie et réponses attendues', () => {
  it('reconnaît délégations et attentes, avec une relance par défaut à 3 jours (9 h, jamais un dimanche)', () => {
    const d = parseWaiting('délègue la compta à Paul pour vendredi', NOW)!
    expect(d).toMatchObject({ title: 'Compta (délégué à Paul)', who: 'Paul', kind: 'delegated', said: true })
    expect(new Date(d.dueAt).getDay()).toBe(5)
    const r = parseWaiting("j'attends la réponse de Paul sur le devis", NOW)!
    expect(r).toMatchObject({ title: 'Devis : réponse de Paul', who: 'Paul', kind: 'reply', said: false })
    expect(new Date(r.dueAt)).toEqual(new Date(2026, 11, 24, 9, 0))
    expect(parseWaiting("j'attends le devis de Marc", NOW)).toMatchObject({ title: 'Devis (attendu de Marc)', who: 'Marc' })
    expect(parseWaiting('Paul doit me renvoyer le contrat signé avant jeudi', NOW)).toMatchObject({ title: 'Contrat signé : renvoyé par Paul', who: 'Paul' })
    expect(parseWaiting('acheter du pain', NOW)).toBeNull()
    expect(parseWaiting("j'attends le bus", NOW)).toBeNull()
    // Vendredi + 3 jours = lundi (le dimanche est sauté)
    expect(new Date(parseWaiting("j'attends le retour de Léa", new Date(2026, 11, 25, 10))!.dueAt).getDay()).toBe(1)
  })

  it('message de relance prêt, plus direct à la 2e ; la relance fait revenir la tâche dans 3 jours', () => {
    const t = { title: 'Devis : réponse de Paul', waitingOn: { who: 'Paul', since: at(16, 10), kind: 'reply' as const } }
    expect(nudgeMessage(t, NOW)).toBe('Bonjour Paul, je reviens vers toi pour devis (on en a parlé il y a 5 jours). As-tu du nouveau ? Merci !')
    expect(waitingLabel(t.waitingOn, NOW)).toBe('En attente de Paul · depuis 5 j')
    const next = afterNudge(t, NOW)
    expect(next.waitingOn).toMatchObject({ nudges: 1 })
    expect(new Date(next.dueAt!)).toEqual(new Date(2026, 11, 24, 9, 0))
    expect(nudgeMessage({ ...t, waitingOn: next.waitingOn! }, NOW)).toMatch(/^Bonjour Paul, je me permets de revenir vers toi pour devis/)
  })

  describe('dans Jarvis', () => {
    let db: CockpitDB
    beforeEach(async () => {
      db = new CockpitDB(`v49-${Math.random()}`)
      A.useDb(db)
      await seed(db)
      resetGraphCache()
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(NOW)
    })
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

    it('« délègue … à Paul » crée une tâche en attente, sans passer par l’IA', async () => {
      await A.setMeta('syncUrl', 'https://box.example'); await A.setMeta('syncToken', 'k')
      const sent = fakeAi({ actions: [{ type: 'task', title: 'Faire la compta' }], confidence: 0.9 })
      const r = await runJarvis('délègue la compta à Paul pour vendredi', { now: NOW })
      expect(r.ok).toBe(true)
      expect(sent).toHaveLength(0)
      const t = (await db.tasks.toArray()).find((x) => x.waitingOn)!
      expect(t).toMatchObject({ title: 'Compta (délégué à Paul)', waitingOn: { who: 'Paul', kind: 'delegated', since: NOW.toISOString() } })
      expect(isWaitingTask(t)).toBe(true)
    })

    it('l’IA peut poser « waitingOn » (conversation, compte rendu) ; sans date, relance dans 3 jours', async () => {
      await A.setMeta('syncUrl', 'https://box.example'); await A.setMeta('syncToken', 'k')
      const sent = fakeAi({ actions: [{ type: 'task', title: 'Devis de la cuisine', waitingOn: 'Marc' }, { type: 'task', title: 'Envoyer les plans à Marc', due: '2026-12-22T10:00' }], confidence: 0.9 })
      await runJarvis('Marc : je t’envoie le devis cette semaine. Moi : top, je t’envoie les plans demain', { now: NOW })
      expect(sent.join('\n')).toMatch(/CONVERSATION/)
      const t = (await db.tasks.toArray()).find((x) => x.title === 'Devis de la cuisine')!
      expect(t.waitingOn).toMatchObject({ who: 'Marc', kind: 'reply' })
      expect(new Date(t.dueAt!)).toEqual(new Date(2026, 11, 24, 9, 0))
    })
  })
})

describe('V0.49 : compte rendu après un rendez-vous', () => {
  const ev = (id: string, title: string, s: number, e: number, extra = {}) => ({ id, title, start: at(21, s), end: at(21, e), ...extra })

  it('reconnaît les réunions, pas le dentiste ni le footing ni les journées entières', () => {
    expect(isMeetingLike(ev('a', 'Point équipe', 10, 11))).toBe(true)
    expect(isMeetingLike(ev('b', 'Call fournisseur', 11, 12))).toBe(true)
    expect(isMeetingLike(ev('c', 'Dentiste', 9, 10))).toBe(false)
    expect(isMeetingLike(ev('d', 'Footing', 7, 8))).toBe(false)
    expect(isMeetingLike(ev('e', 'Réunion', 0, 0, { allDay: true }))).toBe(false)
  })

  it('propose la dernière réunion finie depuis moins de 6 h, une fois', () => {
    const evs = [ev('a', 'Point équipe', 10, 11), ev('b', 'Comité de pilotage', 13, 14), ev('c', 'Réunion du soir', 18, 19), ev('d', 'Réunion du matin', 7, 8)]
    expect(toDebrief(evs, NOW).map((e) => e.id)).toEqual(['b', 'a'])
    expect(toDebrief(evs, NOW, [`b@${at(21, 13).slice(0, 16)}`]).map((e) => e.id)).toEqual(['a'])
    expect(debriefPrefix(evs[1])).toBe('Compte rendu de « Comité de pilotage » (lundi 21 déc.) : ')
  })

  it('« Compte rendu … » est reconnu ; sans IA, la dictée devient une note titrée', () => {
    expect(isDebrief('Compte rendu de « Point équipe » (lundi 21 déc.) : on garde le prestataire B')).toBe(true)
    expect(isDebrief('compte rendu ?')).toBe(false)
    expect(localDebriefNote('Compte rendu de « Point équipe » (lundi 21 déc.) : on garde le prestataire B', NOW)).toEqual({ title: 'CR · Point équipe · 21 déc.', body: '## Notes\non garde le prestataire B' })
  })

  it('notification 5 min après la fin, avec la phrase commencée', () => {
    const items = planPushes({ events: [ev('a', 'Point équipe', 16, 17), ev('c', 'Dentiste', 17, 18)], tasks: [], briefing: () => '', digest: () => '', conflicts: () => [] }, { ...PUSH_DEFAULT, on: true, digest: false, briefing: false }, NOW)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ id: `cr:a@${at(21, 16)}`, at: new Date(2026, 11, 21, 17, 5).toISOString(), title: 'Compte rendu : Point équipe' })
    expect(decodeURIComponent(items[0].url!.split('dire=')[1])).toBe('Compte rendu de « Point équipe » (lundi 21 déc.) : ')
    expect(planPushes({ events: [ev('a', 'Point équipe', 16, 17)], tasks: [], briefing: () => '', digest: () => '', conflicts: () => [] }, { ...PUSH_DEFAULT, on: true, digest: false, briefing: false, debrief: false }, NOW)).toEqual([])
  })

  describe('dans Jarvis', () => {
    let db: CockpitDB
    beforeEach(async () => {
      db = new CockpitDB(`v49cr-${Math.random()}`)
      A.useDb(db)
      await seed(db)
      resetGraphCache()
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(NOW)
    })
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

    it('avec IA : la note, les tâches et les relances sont proposées ensemble, puis appliquées', async () => {
      await A.setMeta('syncUrl', 'https://box.example'); await A.setMeta('syncToken', 'k')
      const sent = fakeAi({
        actions: [
          { type: 'note', title: 'CR · Point équipe · 21 déc.', body: '## Décisions\n- Prestataire B' },
          { type: 'task', title: 'Envoyer le budget', due: '2026-12-23T10:00' },
          { type: 'task', title: 'Maquettes', waitingOn: 'Léa', delegated: true, due: '2026-12-28T09:00' },
        ], confidence: 0.9,
      })
      const r = await runJarvis('Compte rendu de « Point équipe » (lundi 21 déc.) : on garde le prestataire B, j’envoie le budget mercredi, Léa fait les maquettes pour lundi', { now: NOW })
      expect(sent[0]).toMatch(/COMPTE RENDU/)
      expect(r.ok).toBe(false)
      expect(r.message).toMatch(/^Compte rendu : je propose/)
      expect(r.clarify?.options[0]).toBeTruthy()
      const ok = await runJarvis(r.clarify!.options[0], { now: NOW, answer: r.journalId })
      expect(ok.ok).toBe(true)
      expect((await db.notes.toArray()).some((n) => n.title === 'CR · Point équipe · 21 déc.')).toBe(true)
      expect((await db.tasks.toArray()).find((t) => t.title === 'Maquettes')?.waitingOn).toMatchObject({ who: 'Léa', kind: 'delegated' })
    })

    it('sans IA : la note est créée quand même', async () => {
      const r = await runJarvis('Compte rendu de « Point équipe » (lundi 21 déc.) : on garde le prestataire B', { now: NOW })
      expect(r.ok).toBe(true)
      expect((await db.notes.toArray()).find((n) => n.title === 'CR · Point équipe · 21 déc.')?.tags).toContain('cr')
    })
  })
})

describe('V0.49 : créneaux à proposer', () => {
  it('lit la demande : nombre, durée, personne, période', () => {
    const a = parseSlotAsk("propose 3 créneaux d'1 h à Paul la semaine prochaine", NOW)!
    expect(a).toMatchObject({ count: 3, minutes: 60, who: 'Paul' })
    expect(a.from).toEqual(new Date(2026, 11, 28))
    expect(parseSlotAsk('trouve-moi 2 dispos de 30 min pour Léa', NOW)).toMatchObject({ count: 2, minutes: 30, who: 'Léa' })
    expect(parseSlotAsk('mes dispos demain', NOW)).toMatchObject({ count: 3, minutes: 60 })
    expect(parseSlotAsk('propose une sortie', NOW)).toBeNull()
  })

  it('un créneau par jour ouvré, matin puis après-midi, hors rendez-vous (avec marge)', () => {
    const events = [{ id: 'e', title: 'Réunion', start: at(28, 9), end: at(28, 12) }]
    const slots = proposeSlots([], events, NOW, { minutes: 60, count: 3, from: new Date(2026, 11, 28), to: new Date(2026, 11, 31, 23) })
    expect(slots.map((s) => [s.start.getDate(), s.start.getHours(), s.start.getMinutes()])).toEqual([[28, 12, 30], [29, 13, 0], [30, 9, 0]])
    expect(slotsMessage(slots, 'Paul')).toBe('Bonjour Paul, je te propose :\n• lundi 28 décembre de 12 h 30 à 13 h 30\n• mardi 29 décembre de 13 h à 14 h\n• mercredi 30 décembre de 9 h à 10 h\nDis-moi ce qui t’arrange !')
    // Un seul jour : plusieurs créneaux ce jour-là
    expect(proposeSlots([], [], NOW, { minutes: 60, count: 3, from: new Date(2026, 11, 22), to: new Date(2026, 11, 22, 23) })).toHaveLength(3)
  })

  it('e-mail qui parle de se voir : les créneaux partent dans le brouillon', () => {
    expect(wantsMeeting('Tu serais dispo pour un call la semaine prochaine ?')).toBe(true)
    expect(wantsMeeting('Voici la facture de décembre')).toBe(false)
  })

  describe('dans Jarvis', () => {
    let db: CockpitDB
    beforeEach(async () => {
      db = new CockpitDB(`v49s-${Math.random()}`)
      A.useDb(db)
      await seed(db)
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(NOW)
    })
    afterEach(() => vi.useRealTimers())
    it('est une question, et la réponse donne le message et « Copier »', async () => {
      expect(await isQuestionFor("propose 3 créneaux d'1 h à Paul la semaine prochaine", NOW)).toBe(true)
      const a = await answerQuestion("propose 3 créneaux d'1 h à Paul la semaine prochaine", { now: NOW })
      expect(a.text).toMatch(/Bonjour Paul, je te propose :\n• lundi 28 décembre de 9 h à 10 h/)
      expect(a.actions[0].label).toBe('Copier le message')
    })
  })
})

describe('V0.49 : « cr » n’attrape pas « crée »', () => {
  it('« crée une tâche… » n’est pas un compte rendu', () => {
    expect(isDebrief('crée une seule tâche pour toute la journée de demain')).toBe(false)
    expect(isDebrief('CR réunion budget : on valide le devis et Paul relance le client')).toBe(true)
  })
})

describe('V0.50.1 : délégations et attentes, plus de formes', () => {
  beforeEach(async () => {
    const db = new CockpitDB(`v501-${Math.random()}`); A.useDb(db); await seed(db); resetGraphCache()
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
  })
  afterEach(() => { vi.useRealTimers() })

  it('lit les formes inversées, « demande à », « j’attends que », « relance X pour » ; garde les articles', () => {
    expect(parseWaiting("délègue à Marie l'organisation du pot", NOW)).toMatchObject({ title: 'Organisation du pot (délégué à Marie)', who: 'Marie', kind: 'delegated' })
    expect(parseWaiting('confie au plombier la fuite de la cuisine', NOW)).toMatchObject({ title: 'Fuite de la cuisine (délégué au plombier)', who: 'le plombier' })
    expect(parseWaiting('demande à Paul de faire les plans', NOW)).toMatchObject({ title: 'Faire les plans (délégué à Paul)', who: 'Paul', kind: 'delegated' })
    expect(parseWaiting("j'attends que Léa me rappelle", NOW)).toMatchObject({ title: 'Rappel de Léa', who: 'Léa', kind: 'reply' })
    expect(parseWaiting("j'attends que le garage me renvoie le devis", NOW)).toMatchObject({ title: 'Devis : renvoyé par le garage', who: 'le garage' })
    expect(parseWaiting("j'attends la réponse du notaire", NOW)).toMatchObject({ title: 'Réponse du notaire', who: 'le notaire' })
    expect(parseWaiting('en attente du remboursement de la mutuelle', NOW)).toMatchObject({ title: 'Remboursement (attendu de la mutuelle)', who: 'la mutuelle' })
    expect(parseWaiting('confie les courses à mon frère', NOW)).toMatchObject({ who: 'mon frère' })
    const r = parseWaiting('relance Paul pour le devis lundi', NOW)!
    expect(r).toMatchObject({ title: 'Devis (attendu de Paul)', kind: 'reply', said: true })
    expect(new Date(r.dueAt).getDay()).toBe(1)
    expect(parseWaiting("j'attends quoi de Paul ?", NOW)).toBeNull()
    expect(parseWaiting('relance-moi pour le devis demain', NOW)).toBeNull()
    expect(waitingLabel({ who: 'le notaire', kind: 'reply', since: NOW.toISOString() }, NOW)).toBe('En attente du notaire · depuis aujourd’hui')
    expect(nudgeMessage({ title: 'Réponse du notaire', waitingOn: { who: 'le notaire', kind: 'reply', since: NOW.toISOString() } }, NOW)).toMatch(/^Bonjour,/)
  })

  it('« qu’est-ce que j’attends ? », « j’attends quoi de Paul ? », « mes délégations »', async () => {
    await runJarvis('délègue la compta à Paul', { now: NOW, fallback: 'ask' })
    await runJarvis("j'attends le devis de Marc", { now: NOW, fallback: 'ask' })
    expect(await isQuestionFor("qu'est-ce que j'attends ?", NOW)).toBe(true)
    const all = await answerQuestion("qu'est-ce que j'attends ?", { now: NOW })
    expect(all.text).toBe('2 attentes :')
    expect(all.items.map((i) => i.label).sort()).toEqual(['Compta (délégué à Paul)', 'Devis (attendu de Marc)'])
    expect((await answerQuestion("j'attends quoi de Paul ?", { now: NOW })).text).toBe('1 attente de Paul :')
    expect((await answerQuestion('mes délégations', { now: NOW })).items).toHaveLength(1)
    expect((await answerQuestion("j'attends quoi de Léa ?", { now: NOW })).text).toBe('Tu n’attends rien de Léa en ce moment.')
  })
})
