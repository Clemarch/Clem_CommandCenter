import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { runDataCheck, runJarvis, searchByMeaning } from './run'
import { localSynth, noteIntent, pastDatesIn, statementsOf, withSection } from './notesAi'
import { resetGraphCache } from '../network'

const NOW = new Date(2026, 11, 8, 10, 0)

describe('V0.22 : notes et mémoire', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v22c-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  const withAi = async (reply: (system: string, user: string) => string) => {
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { messages: Array<{ content: string }> }
      return new Response(JSON.stringify({ content: reply(body.messages[0].content, body.messages[1].content) }), { status: 200 })
    }))
  }

  it('reconnaît les demandes sur une note', () => {
    expect(noteIntent('résume')).toBe('summary')
    expect(noteIntent('fais-moi un plan d’action')).toBe('plan')
    expect(noteIntent('crée les tâches')).toBe('extract')
    expect(noteIntent('extrais les actions')).toBe('extract')
    expect(noteIntent('supprime')).toBeNull()
  })

  it('la section de Jarvis va en tête et se remplace sans toucher au reste', () => {
    const b1 = withSection('Texte original', 'Résumé (Jarvis)', '- a')
    expect(b1).toBe('## Résumé (Jarvis)\n- a\n\n---\n\nTexte original')
    const b2 = withSection(b1, 'Résumé (Jarvis)', '- b')
    expect(b2).toContain('- b')
    expect(b2).not.toContain('- a')
    expect(b2.endsWith('Texte original')).toBe(true)
    expect(localSynth('- [ ] appeler le plombier demain\nUne longue phrase de contexte ici.', 'plan')).toMatch(/- \[ \] /)
  })

  it('« résume » sur une note ouverte : résumé de l’IA en tête, annulable', async () => {
    await withAi(() => '- **Bali** du 3 au 10 mars\n- Budget 2 000 €')
    const n = await A.saveNote({ title: 'Voyage', body: 'Long texte sur Bali, du 3 au 10 mars, budget 2000 euros.' })
    const r = await runJarvis('résume', { focus: [{ type: 'note', id: n.id, label: 'Voyage', auto: true }], now: NOW })
    expect(r.ok).toBe(true)
    expect(r.message).toMatch(/Résumé ajouté/)
    const after = (await db.notes.get(n.id))!.body
    expect(after.startsWith('## Résumé (Jarvis)\n- **Bali**')).toBe(true)
    expect(after).toContain('Long texte sur Bali')
    await r.undo!()
    expect((await db.notes.get(n.id))!.body).toBe('Long texte sur Bali, du 3 au 10 mars, budget 2000 euros.')
  })

  it('« crée les tâches » sans IA : les actions repérées deviennent des tâches liées à la note', async () => {
    const pid = await A.createProject({ name: 'Maison' })
    const n = await A.saveNote({ title: 'Travaux', body: '- [ ] Appeler le plombier\n- [ ] Acheter la peinture', projectId: pid })
    const r = await runJarvis('crée les tâches', { focus: [{ type: 'note', id: n.id, label: 'Travaux' }], now: NOW })
    expect(r.ok).toBe(true)
    const made = await db.tasks.filter((t) => t.sourceNoteId === n.id).toArray()
    expect(made.map((t) => t.title).sort()).toEqual(['Acheter la peinture', 'Appeler le plombier'])
  })

  it('recherche par le sens : l’IA élargit les mots et trie', async () => {
    await A.saveNote({ title: 'Mutuelle', body: 'Remboursement des lunettes par la complémentaire santé.' })
    await A.saveNote({ title: 'Recette', body: 'Gâteau au chocolat.' })
    const local = await searchByMeaning('lunettes')
    expect(local.hits.map((h) => h.label)).toContain('Mutuelle')
    await withAi((system) => (system.includes('synonymes') ? JSON.stringify({ words: ['opticien', 'lunettes', 'mutuelle'] }) : JSON.stringify({ hits: [{ n: 1, why: 'parle de remboursement optique' }] })))
    const r = await searchByMeaning('opticien', { ai: true })
    expect(r.ai).toBe(true)
    expect(r.hits[0]).toMatchObject({ label: 'Mutuelle', why: 'parle de remboursement optique' })
  })

  it('incohérences : phrases clés, dates passées, contradiction signalée par l’IA dans le contrôle', async () => {
    expect(pastDatesIn('Départ le 3 mars 2026 et retour le 12/01/2027', NOW)).toEqual(['3 mars 2026'])
    const a = await A.saveNote({ title: 'Devis A', body: 'On part sur le prestataire B, budget 3000 €.' })
    const b = await A.saveNote({ title: 'Devis B', body: 'Décidé : prestataire C finalement.' })
    expect(statementsOf([{ ...a }, { ...b }]).length).toBe(2)
    await withAi(() => JSON.stringify({ issues: [{ a: 1, b: 2, kind: 'contradiction', why: 'deux prestataires retenus' }] }))
    const r = await runJarvis('cherche les incohérences', { now: NOW })
    expect(r.message).toMatch(/contradiction/)
    const check = await A.getMeta<{ findings: Array<{ id: string; items: Array<{ id: string }> }> }>('dataCheck')
    const f = check!.findings.find((x) => x.id === 'contradiction')!
    expect(f.items.map((i) => i.id).sort()).toEqual([a.id, b.id].sort())
    void runDataCheck
  })
})
