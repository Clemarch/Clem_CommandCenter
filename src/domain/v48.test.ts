import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../db/schema'
import { seed } from '../db/seed'
import * as A from './actions'
import { resetGraphCache } from './network'
import { runPendingJarvisInbox } from './jarvis/run'

const NOW = new Date(2026, 11, 20, 18, 0)
const LANKA = `# Sri Lanka : nos bonnes adresses et conseils
Cafe Chill, Ella : le meilleur rooftop, curry délicieux.
Hôtel 98 Acres, Ella : vue sur les plantations.
Conseils : réserver la 2e classe du train Kandy–Ella, prévoir du liquide, éviter la côte ouest en mai.`

function fakeAi(plan: unknown) {
  const sent: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { messages?: Array<{ content: string }> }
    sent.push((body.messages ?? []).map((m) => m.content).join('\n'))
    return new Response(JSON.stringify({ content: JSON.stringify(plan) }), { status: 200 })
  }))
  return sent
}

describe('V0.48 : une liste d’adresses et une note d’astuces par pays', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v48-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('« Sri Lanka » sur des captures : l’IA reçoit la règle, la liste et la note sont créées', async () => {
    await A.createProject({ name: 'Sri Lanka' })
    const sent = fakeAi({
      confidence: 0.9,
      actions: [
        { type: 'list', name: 'Adresses Sri Lanka', project: 'P1' },
        { type: 'listAdd', list: 'NEW', items: [{ text: 'Cafe Chill', kind: 'place', summary: 'Rooftop à Ella, curry délicieux.' }, { text: '98 Acres', kind: 'place', summary: 'Hôtel à Ella avec vue sur les plantations.' }] },
        { type: 'note', title: 'Sri Lanka : astuces et avis', body: '## Se déplacer\n- Train Kandy–Ella : réserver la 2e classe\n## Argent\n- Prévoir du liquide', project: 'P1' },
      ],
    })
    await A.captureInbox({ kind: 'text', text: `Jarvis Sri Lanka\n---\n${LANKA}`, source: 'reminders' })
    await runPendingJarvisInbox()
    expect(sent[0]).toContain('GUIDE D\'UN PAYS OU D\'UNE VILLE')
    expect(sent[0]).toContain('LISTE OU NOTE')
    const list = (await db.lists.filter((l) => l.name === 'Adresses Sri Lanka').first())!
    expect(await db.listItems.where('listId').equals(list.id).count()).toBe(2)
    const note = (await db.notes.filter((n) => n.title === 'Sri Lanka : astuces et avis').first())!
    expect(note.body).toContain('## Se déplacer')
    expect(note.projectId).toBe(list.projectId)
  })

  it('capture d’une musique : un élément « music » dans Musique à écouter', async () => {
    fakeAi({ confidence: 0.9, actions: [{ type: 'list', name: 'Musique à écouter' }, { type: 'listAdd', list: 'NEW', items: [{ text: 'Nightcall — Kavinsky', kind: 'music', summary: 'Album OutRun, synthwave.' }] }] })
    await A.captureInbox({ kind: 'text', text: 'Jarvis à écouter\n---\nShazam : Nightcall, Kavinsky, OutRun', source: 'reminders' })
    await runPendingJarvisInbox()
    const li = (await db.listItems.filter((i) => i.text === 'Nightcall — Kavinsky').first())!
    expect(li.kind).toBe('music')
  })
})
