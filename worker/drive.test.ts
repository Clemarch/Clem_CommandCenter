import { describe, expect, it, vi } from 'vitest'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
// @ts-expect-error module JS autonome, sans types
import { googleCallback, googleStart, mailAccounts, saveMailState } from './mailcenter.js'
// @ts-expect-error module JS autonome, sans types
import { refreshMirror } from './drive.js'
import { fakeD1 } from './testkit'

const auth = { Authorization: 'Bearer k' }

describe('V0.37 : résumé du widget copié dans Google Drive (widget Claude)', () => {
  it('connexion « Drive seul », puis chaque résumé crée puis réécrit le même fichier, avec les e-mails', async () => {
    const env = { TOKEN: 'k', DB: fakeD1(), GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csec' }
    const link = new URL(await googleStart(env, 'https://w.dev', 'moi@gmail.example', true))
    expect(link.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file openid email')
    const idToken = `x.${btoa(JSON.stringify({ email: 'moi@gmail.example' }))}.y`
    const calls: Array<{ url: string; method?: string; body?: string; type?: string }> = []
    const fetchImpl = vi.fn(async (url: string, init: RequestInit = {}) => {
      const body = typeof init.body === 'string' ? init.body : String(init.body ?? '')
      calls.push({ url, method: init.method, body, type: (init.headers as Record<string, string> | undefined)?.['Content-Type'] })
      if (url.includes('oauth2.googleapis.com')) {
        const p = new URLSearchParams(body)
        return new Response(JSON.stringify(p.get('grant_type') === 'authorization_code' ? { refresh_token: 'r-drive', id_token: idToken, scope: 'https://www.googleapis.com/auth/drive.file openid email' } : { access_token: 'a-drive' }))
      }
      if (url.includes('uploadType=multipart')) return new Response(JSON.stringify({ id: 'f1' }))
      return new Response('{}')
    })
    const ok = await googleCallback(env, new URL(`https://w.dev/oauth/google/callback?state=${link.searchParams.get('state')}&code=c`), fetchImpl)
    expect(await ok.text()).toContain('Google Drive connecté')
    // Ce compte n'est pas une boîte e-mail : rien n'est relevé
    expect(await mailAccounts(env, fetchImpl)).toEqual([])

    const snap = { at: '2026-12-15T05:00:00Z', day: '2026-12-15', focus: [{ t: 'Impôts' }], next: [], inbox: 0, late: 0, alerts: [], streaks: [], wait: [{ t: 'Attendre le devis', d: 2 }] }
    const post = () => handle(new Request('https://w.dev/box/widget?replace=1', { method: 'POST', headers: auth, body: JSON.stringify(snap) }), env, fetchImpl) as Promise<Response>
    expect((await post()).status).toBe(200)
    const created = calls.find((c) => c.url.includes('uploadType=multipart'))!
    expect(created.type).toMatch(/^multipart\/related; boundary=/)
    expect(created.body).toContain('"name":"Cockpit widget.json"')
    expect(created.body).toContain('"wait":[{"t":"Attendre le devis","d":2}]')
    expect(created.body).toContain('"mail":{"todo":0,"relaunch":0,"waiting":0,"top":[]}')
    await post()
    const patch = calls.filter((c) => c.method === 'PATCH')
    expect(patch).toHaveLength(1)
    expect(patch[0].url).toBe('https://www.googleapis.com/upload/drive/v3/files/f1?uploadType=media')
    const st = await (await handle(new Request('https://w.dev/mail/status', { headers: auth }), env)).json()
    expect(st.drive).toMatchObject({ user: 'moi@gmail.example', wrote: expect.any(String) })
    expect(JSON.stringify(st)).not.toMatch(/r-drive|a-drive/)
  })

  it('V1.03 : un fichier sans emoji (le connecteur Drive de Claude coupait la fin), suivi tous les quarts d’heure', async () => {
    const env = { TOKEN: 'k', DB: fakeD1(), GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csec' }
    await saveMailState(env.DB, 'drive', { user: 'paul@mail.example', refresh: 'r', fileId: 'f1' })
    let down = false
    const files: string[] = []
    const fetchImpl = vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.includes('oauth2.googleapis.com')) return new Response(JSON.stringify({ access_token: 'a' }))
      if (down) return new Response('', { status: 503 })
      files.push(String(init.body))
      return new Response('{}')
    })
    const snap = { at: '2026-12-31T05:00:00Z', day: '2026-12-31', focus: [], next: [], late: 1, ends: [{ n: '🏖️ Finlande', d: 9 }], threads: [], here: { courses: ['x'] }, pins: 5, lock: [{ t: 'Réviser le solfège', k: 1, d: '2026-12-28T17:00:00.000Z', i: 'id', c: '🔁 Réviser le solfège' }] }
    const post = (s: object) => handle(new Request('https://w.dev/box/widget?replace=1', { method: 'POST', headers: auth, body: JSON.stringify(s) }), env, fetchImpl) as Promise<Response>
    await post(snap)
    expect(files[0]).not.toMatch(/[\u{10000}-\u{10ffff}]/u)
    expect(JSON.parse(files[0])).toMatchObject({ ends: [{ n: 'Finlande', d: 9 }], lock: [{ t: 'Réviser le solfège', k: 1, d: '2026-12-28T17:00:00.000Z' }] })
    // Le casier du script Scriptable garde tout
    expect(await (await handle(new Request('https://w.dev/box/widget?format=json', { headers: auth }), env)).text()).toContain('🔁 Réviser')
    // Rien de neuf : rien n'est réécrit
    expect(await refreshMirror(env, fetchImpl)).toEqual({ skipped: 'same' })
    // Drive en panne pendant un dépôt : refait au quart d'heure suivant
    down = true
    await post({ ...snap, late: 0 })
    expect(files).toHaveLength(1)
    down = false
    expect(await refreshMirror(env, fetchImpl)).toMatchObject({ ok: true })
    expect(JSON.parse(files[1]).late).toBe(0)
  })

  it('sans Drive connecté, le résumé est déposé comme avant, sans appel à Google', async () => {
    const env = { TOKEN: 'k', DB: fakeD1() }
    const fetchImpl = vi.fn(async () => new Response('{}'))
    const r = await handle(new Request('https://w.dev/box/widget', { method: 'POST', headers: auth, body: '{"focus":[]}' }), env, fetchImpl) as Response
    expect(r.status).toBe(200)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
