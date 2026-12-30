import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { applyInboxPlan, runPendingJarvisInbox } from './run'
import { loneLink } from './inbox'

const NOW = new Date(2026, 11, 19, 18, 0)
const REEL = 'https://www.instagram.com/reel/DAbc123/?igsh=MWx0'
const PAGE = {
  url: REEL, kind: 'instagram', title: 'Reel de @lyon.food', site: 'Instagram', description: '@lyon.food', media: 'reel', transcribed: true,
  text: 'Légende : Le meilleur bouchon de Lyon 🍷 Daniel et Denise, 156 rue de Créqui\nTranscription de l\'audio du Reel : réservez deux jours avant, le tablier de sapeur est incroyable.',
}
const PLAN = {
  confidence: 0.9,
  say: 'Un bouchon lyonnais recommandé par @lyon.food : je l’ajoute à tes lieux à Lyon.',
  actions: [
    { type: 'list', name: 'Lieux Lyon' },
    { type: 'listAdd', list: 'NEW', items: [{ text: 'Daniel et Denise', kind: 'place', address: '156 rue de Créqui, Lyon', summary: 'Bouchon réputé pour son tablier de sapeur ; réserver deux jours avant.', author: '@lyon.food' }] },
  ],
}

/** IA simulée : /read lit le Reel ; le reste répond avec le plan. Les corps envoyés à l'IA sont gardés. */
function fakeAi(pages: Record<string, unknown>) {
  const sent: Array<{ url: string; all: string }> = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    const all = Array.isArray(body.messages) ? (body.messages as Array<{ content: string }>).map((m) => m.content).join('\n') : JSON.stringify(body)
    sent.push({ url, all })
    if (url.endsWith('/read')) {
      const p = pages[String(body.url)]
      return p ? new Response(JSON.stringify(p), { status: 200 }) : new Response('illisible', { status: 422 })
    }
    return new Response(JSON.stringify({ content: JSON.stringify(PLAN) }), { status: 200 })
  }))
  return sent
}

describe('V0.47 : Reels partagés sans consigne, lus et rangés par thème', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v47-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('lien seul : reconnu, quelques mots autour au plus, jamais un contenu déjà lu', () => {
    expect(loneLink(REEL)).toBe(REEL)
    expect(loneLink(`Regarde ça ${REEL}`)).toBe(REEL)
    expect(loneLink(`[Reel Instagram : ${REEL}]\nLégende : …`)).toBeUndefined()
    expect(loneLink(`${REEL} https://example.com/x`)).toBeUndefined()
    expect(loneLink('Un long e-mail qui cite un lien https://example.com au milieu de beaucoup de texte, bien plus que douze mots au total ici.')).toBeUndefined()
  })

  it('Reel partagé sans consigne et pas encore lu : lu par le Cockpit, rangé par thème sur proposition', async () => {
    const sent = fakeAi({ [REEL]: PAGE })
    const id = await A.captureInbox({ kind: 'text', text: `Jarvis \n---\n${REEL}`, source: 'reminders' })
    await runPendingJarvisInbox()
    expect(sent.some((s) => s.url.endsWith('/read'))).toBe(true)
    const ai = sent.find((s) => !s.url.endsWith('/read'))!
    expect(ai.all).toContain('156 rue de Créqui')
    expect(ai.all).toContain('REEL OU PUBLICATION INSTAGRAM partagé sans consigne')
    // Plusieurs actions tirées d'un lien : à valider d'un geste, rien n'est créé seul
    const item = (await db.inbox.get(id))!
    expect(item.status).toBe('new')
    expect(item.aiPlan?.lines).toHaveLength(2)
    expect(await db.lists.filter((l) => l.name === 'Lieux Lyon').count()).toBe(0)
    expect((await applyInboxPlan(id)).ok).toBe(true)
    const li = (await db.listItems.filter((i) => i.text === 'Daniel et Denise').first())!
    expect(li.kind).toBe('place')
    expect(li.url).toBe(REEL)
  })

  it('Reel déjà lu par la boîte aux lettres : pas relu, et le lien du Reel suit l’élément', async () => {
    const sent = fakeAi({})
    const id = await A.captureInbox({ kind: 'text', text: `Jarvis \n---\n[Reel Instagram : ${REEL}]\nTitre : Reel de @lyon.food\n${PAGE.text}`, source: 'reminders' })
    await runPendingJarvisInbox()
    expect(sent.some((s) => s.url.endsWith('/read'))).toBe(false)
    expect((await applyInboxPlan(id)).ok).toBe(true)
    expect((await db.listItems.filter((i) => i.text === 'Daniel et Denise').first())!.url).toBe(REEL)
  })
})
