import { describe, expect, it } from 'vitest'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
// @ts-expect-error module JS autonome, sans types
import { actOn, pollMail } from './mailcenter.js'
import { fakeD1, fakeImap, PARCEL, PROMO } from './testkit'

const auth = { Authorization: 'Bearer k', 'Content-Type': 'application/json' }
const PROMO2 = PROMO.replace('-50% ce week-end', 'Nouveautés de la semaine')
const ASIDE = '"&AMA- lire"'

function setup(opts: { move?: boolean; uidplus?: boolean } = {}) {
  const env = { TOKEN: 'k', DB: fakeD1(), IMAP_HOST: 'imap.laposte.example', IMAP_USER: 'moi@laposte.example', IMAP_PASS: 'secret' }
  const log: string[] = []
  const imap = () => fakeImap({ 11: PARCEL, 12: PROMO, 13: PROMO2 }, log, false, { ...opts, folders: ['* LIST (\\HasNoChildren) "/" "INBOX"', '* LIST (\\HasNoChildren) "/" "Corbeille"'] })
  const call = async (path: string, body?: unknown) => {
    const r = (await handle(new Request(`https://w.dev${path}`, { method: body ? 'POST' : 'GET', headers: auth, ...(body ? { body: JSON.stringify(body) } : {}) }), env, fetch, imap)) as Response
    return { status: r.status, data: r.headers.get('Content-Type')?.includes('json') ? await r.json() : await r.text() }
  }
  const rows = async () => (await env.DB.prepare('SELECT * FROM mail_msgs ORDER BY uid').all()).results as Array<Record<string, unknown>>
  return { env, log, imap, call, rows }
}

describe('V0.38 : le tri du Cockpit se voit dans la boîte (dossier « À lire »)', () => {
  it('sans dossier « À lire » choisi, rien ne bouge dans la boîte', async () => {
    const { env, log, imap } = setup()
    await pollMail(env, imap, new Date(2026, 11, 15, 9))
    expect(log.some((l) => /UID MOVE/.test(l))).toBe(false)
  })

  it('crée « À lire », y range ce qui est mis de côté, et le suit ensuite (relire, Corbeille, À traiter)', async () => {
    const { env, log, imap, call, rows } = setup()
    await pollMail(env, imap, new Date(2026, 11, 15, 9))
    const aside = (await rows()).filter((r) => r.kind === 'aside').map((r) => r.uid)
    expect(aside).toEqual([12, 13])

    log.length = 0
    const saved = await call('/mail/folders/save', { acc: 'imap', map: { junk: '', trash: 'Corbeille', archive: '' }, createAside: true })
    expect(saved.status).toBe(200)
    expect(saved.data.tidied).toBe(2)
    expect(log.some((l) => l.endsWith(`CREATE ${ASIDE}`))).toBe(true)
    expect(log.some((l) => l.endsWith(`UID MOVE 13,12 ${ASIDE}`))).toBe(true)
    const placed = (await rows()).filter((r) => r.place)
    expect(placed.map((r) => [r.uid, r.place, r.place_uid, r.place_validity])).toEqual([[12, '&AMA- lire', 112, 9], [13, '&AMA- lire', 113, 9]])

    // Relu dans son dossier, pas dans la Réception
    log.length = 0
    const id12 = placed[0].id as string, id13 = placed[1].id as string
    const read = await call('/mail/read', { id: id12 })
    expect(read.status).toBe(200)
    expect(log.some((l) => l.endsWith(`EXAMINE ${ASIDE}`))).toBe(true)
    expect(log.some((l) => /UID FETCH 112 /.test(l))).toBe(true)

    // Corbeille depuis « À lire »
    log.length = 0
    expect((await actOn(env, [id12], 'trash', undefined, imap)).done).toEqual([id12])
    expect(log.some((l) => l.endsWith(`SELECT ${ASIDE}`))).toBe(true)
    expect(log.some((l) => l.endsWith('UID MOVE 112 "Corbeille"'))).toBe(true)
    expect((await rows()).find((r) => r.id === id12)).toMatchObject({ state: 'trashed', place: null })

    // « À traiter » : retour dans la Réception, avec sa nouvelle adresse
    log.length = 0
    expect((await actOn(env, [id13], 'toInbox', undefined, imap)).done).toEqual([id13])
    expect(log.some((l) => l.endsWith('UID MOVE 113 "INBOX"'))).toBe(true)
    expect((await rows()).find((r) => r.id === id13)).toMatchObject({ kind: 'jarvis', uid: 13, validity: 7, place: null })

    // La relève suivante ne déplace plus rien (déjà rangé ou reclassé)
    log.length = 0
    await pollMail(env, imap, new Date(2026, 11, 15, 10))
    expect(log.some((l) => /UID MOVE/.test(l))).toBe(false)
  })

  it('sans MOVE : copie, puis suppression dans la Réception, avec le suivi par COPYUID', async () => {
    const { env, log, imap, call, rows } = setup({ move: false })
    await pollMail(env, imap, new Date(2026, 11, 15, 9))
    log.length = 0
    expect((await call('/mail/folders/save', { acc: 'imap', map: { junk: '', trash: '', archive: '', aside: 'Lectures' } })).data.tidied).toBe(2)
    expect(log.some((l) => l.endsWith('UID COPY 13,12 "Lectures"'))).toBe(true)
    expect(log.some((l) => l.endsWith('UID EXPUNGE 13,12'))).toBe(true)
    expect((await rows()).filter((r) => r.place === 'Lectures').length).toBe(2)
  })

  it('une boîte sans UIDPLUS : rien n’est déplacé, et le Cockpit le dit au lieu de réessayer', async () => {
    const { env, log, imap, call } = setup({ uidplus: false })
    await pollMail(env, imap, new Date(2026, 11, 15, 9))
    log.length = 0
    expect((await call('/mail/folders/save', { acc: 'imap', map: { junk: '', trash: '', archive: '', aside: 'Lectures' } })).data.tidied).toBe(0)
    expect(log.some((l) => /UID (MOVE|COPY)/.test(l))).toBe(false)
    const folders = await call('/mail/folders', { acc: 'imap' })
    expect(folders.data.map.aside).toBe('')
    expect(folders.data.map.asideError).toMatch(/ne permet pas/)
  })
})
