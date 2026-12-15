import { describe, expect, it, vi } from 'vitest'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
// @ts-expect-error module JS autonome, sans types
import { googleCallback, googleStart, mailAccounts } from './mailcenter.js'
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

  it('sans Drive connecté, le résumé est déposé comme avant, sans appel à Google', async () => {
    const env = { TOKEN: 'k', DB: fakeD1() }
    const fetchImpl = vi.fn(async () => new Response('{}'))
    const r = await handle(new Request('https://w.dev/box/widget', { method: 'POST', headers: auth, body: '{"focus":[]}' }), env, fetchImpl) as Response
    expect(r.status).toBe(200)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
