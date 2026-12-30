import { describe, expect, it } from 'vitest'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
// @ts-expect-error module JS autonome, sans types
import { actOn, boxFolders, pollMail } from './mailcenter.js'
// @ts-expect-error module JS autonome, sans types
import { guessFolders } from './mail.js'
import { fakeD1, fakeImap, PARCEL } from './testkit'

const auth = { Authorization: 'Bearer k', 'Content-Type': 'application/json' }
const f = (label: string, use?: string) => ({ name: label, label, ...(use ? { use } : {}) })

describe('V0.37.1 : dossiers de la boîte (Spam, Corbeille, Archiver)', () => {
  it('devine les dossiers où qu’ils soient rangés', () => {
    expect(guessFolders([f('INBOX'), f('INBOX/Indésirables'), f('INBOX.Corbeille'), f('Archives')])).toEqual({ junk: 'INBOX/Indésirables', trash: 'INBOX.Corbeille', archive: 'Archives' })
    expect(guessFolders([f('Spam-La Poste'), f('Courrier', 'junk')]).junk).toBe('Courrier')
    expect(guessFolders([f('INBOX')])).toEqual({ junk: '', trash: '', archive: '' })
  })

  it('sans dossier reconnu, Spam renvoie vers la correspondance ; une fois choisi, il y va', async () => {
    const env = { TOKEN: 'k', DB: fakeD1(), IMAP_HOST: 'imap.laposte.example', IMAP_USER: 'moi@laposte.example', IMAP_PASS: 'secret' }
    const folders = ['* LIST (\\HasNoChildren) "/" "INBOX"', '* LIST (\\HasNoChildren) "/" "Courrier frauduleux"', '* LIST (\\HasNoChildren) "/" "Corbeille"']
    const mails = { 11: PARCEL }
    const log: string[] = []
    const imap = () => fakeImap(mails, log, false, { folders })
    await pollMail(env, imap, new Date(2026, 11, 15, 9))
    const call = (path: string, body?: unknown) => handle(new Request(`https://w.dev${path}`, { method: body ? 'POST' : 'GET', headers: auth, ...(body ? { body: JSON.stringify(body) } : {}) }), env, fetch, imap) as Promise<Response>
    let st = await (await call('/mail/status')).json()
    expect(st.boxes[0]).toMatchObject({ key: 'imap', mapped: false })
    const id = (await (await call('/mail/list?view=all')).json()).messages[0].id
    const r1 = await actOn(env, [id], 'spam', undefined, imap)
    expect(r1.failed[0].error).toBe('Dossier Indésirables introuvable : choisis-le dans « Dossiers de la boîte »')

    // V0.37.2 : par la vraie route (le GET « Ranger dans… » du même chemin ne doit pas prendre le POST)
    const viaRoute = await call('/mail/folders', { acc: 'imap' })
    expect(viaRoute.status).toBe(200)
    expect((await viaRoute.json()).folders.map((x: { label: string }) => x.label)).toEqual(['INBOX', 'Courrier frauduleux', 'Corbeille'])
    const list = await boxFolders(env, 'imap', imap)
    expect(list.folders.map((x: { label: string }) => x.label)).toEqual(['INBOX', 'Courrier frauduleux', 'Corbeille'])
    expect(list.guess).toEqual({ junk: '', trash: 'Corbeille', archive: '' })
    expect(list.map).toBeNull()
    expect((await call('/mail/folders/save', { acc: 'inconnue', map: {} })).status).toBe(404)
    await call('/mail/folders/save', { acc: 'imap', map: { junk: 'Courrier frauduleux', trash: 'Corbeille', archive: '' } })
    st = await (await call('/mail/status')).json()
    expect(st.boxes[0].mapped).toBe(true)

    log.length = 0
    expect((await actOn(env, [id], 'spam', undefined, imap)).done).toEqual([id])
    expect(log.some((l) => /UID MOVE 11 "Courrier frauduleux"/.test(l))).toBe(true)
  })
})
