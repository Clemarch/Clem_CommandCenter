// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { db } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../../domain/actions'
import { NavProvider } from '../../app/nav'
import { ToastProvider } from '../../ui/Toast'
import { MailView } from './MailView'
import { MailSettings } from './MailSettings'
import type { MailList, MailMsg } from '../../domain/mail'

const msg = (id: string, extra: Partial<MailMsg>): MailMsg => ({ id, acc: 'imap', box: 'La Poste', at: new Date().toISOString(), from: 'Zara <newsletter@zara.com>', sender: 'zara.com', subject: 'Soldes', snippet: 'Jusqu’à -50 %', kind: 'aside', cat: 'newsletter', seen: false, state: 'new', ...extra })
const LIST: MailList = {
  messages: [msg('1', { from: 'Mondial Relay <noreply@mondialrelay.fr>', sender: 'mondialrelay.fr', subject: 'Votre colis vous attend', kind: 'jarvis', cat: 'action', state: 'sent' }), msg('2', {}), msg('3', { subject: 'Nouveautés' })],
  counts: { todo: 3, important: 1, aside: 2, done: 0, all: 3 },
  senders: [{ sender: 'zara.com', name: 'Zara <newsletter@zara.com>', n: 2, unsub: 'https://zara.com/unsub' }],
  week: { received: 3, important: 1, analysed: 1, trashed: 0, archived: 0 },
}

describe('centre e-mails (interface)', () => {
  const calls: Array<{ url: string; body?: unknown }> = []
  beforeEach(async () => {
    A.useDb(db)
    await db.delete(); await db.open(); await seed(db)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    calls.length = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (url.includes('/mail/rules')) return new Response(JSON.stringify({ important: [], aside: [], ignore: [] }))
      if (url.includes('/mail/google/start')) return new Response(JSON.stringify({ url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' }))
      if (url.includes('/mail/probe')) return new Response(JSON.stringify({ configured: true, boxes: [{ key: 'g:moi@essec.edu', box: 'ESSEC', google: true, read: 0, kept: 0, aside: 0, state: 'auth', error: 'Google refuse la connexion (invalid_grant)', since: new Date().toISOString() }] }))
      if (url.includes('/mail/status')) return new Response(JSON.stringify({ configured: true, boxes: [{ key: 'imap', box: 'La Poste', read: 3, kept: 1, aside: 2, at: new Date().toISOString() }] }))
      if (url.includes('/mail/list')) return new Response(JSON.stringify(LIST))
      if (url.includes('/mail/act') || url.includes('/mail/sender')) return new Response(JSON.stringify({ done: ['2'], failed: [] }))
      return new Response('{}')
    }))
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })
  const ui = () => render(<NavProvider><ToastProvider><MailView /></ToastProvider></NavProvider>)

  it('montre chaque message, les compteurs et le ménage par expéditeur', async () => {
    ui()
    expect(await screen.findByText('Votre colis vous attend')).toBeTruthy()
    expect(screen.getByText('3 à décider · 1 important')).toBeTruthy()
    expect(screen.getByText('Ménage rapide')).toBeTruthy()
    expect(screen.getByText('2 messages · zara.com ·', { exact: false })).toBeTruthy()
  })

  it('ouvre un message et l’envoie à la corbeille de la boîte', async () => {
    ui()
    fireEvent.click(await screen.findByText('Soldes'))
    await screen.findByText('Lire le message')
    fireEvent.click(screen.getAllByText('Corbeille').at(-1)!)
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/mail/act'))).toBe(true))
    expect(calls.find((c) => c.url.endsWith('/mail/act'))!.body).toEqual({ ids: ['2'], action: 'trash' })
  })

  it('sélection multiple : archive par lot', async () => {
    ui()
    fireEvent.click(await screen.findByText('Sélectionner'))
    fireEvent.click(screen.getByText('Tout sélectionner'))
    fireEvent.click(screen.getAllByText('Archiver').at(-1)!)
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/mail/act'))).toBe(true))
    expect(calls.find((c) => c.url.endsWith('/mail/act'))!.body).toMatchObject({ ids: ['1', '2', '3'], action: 'archive' })
  })

  it('ménage par expéditeur : corbeille + mis de côté à l’avenir', async () => {
    ui()
    await screen.findByText('Ménage rapide')
    // La première « Corbeille » de l'écran est celle du ménage rapide
    fireEvent.click(screen.getAllByText('Corbeille')[0])
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/mail/sender'))).toBe(true))
    expect(calls.find((c) => c.url.endsWith('/mail/sender'))!.body).toEqual({ sender: 'zara.com', action: 'trash', rule: 'aside' })
  })

  it('V0.31.1 : « Connecter un compte Google » ouvre l’onglet au toucher puis y charge la page Google', async () => {
    const tab = { closed: false, opener: {} as unknown, location: { href: '' }, close: vi.fn() }
    const open = vi.fn(() => tab)
    vi.stubGlobal('open', open)
    render(<NavProvider><ToastProvider><MailSettings open status={{ configured: true, google: true, boxes: [] }} onClose={() => {}} onChanged={() => {}} /></ToastProvider></NavProvider>)
    fireEvent.click(screen.getByText('Connecter un compte Google'))
    expect(open).toHaveBeenCalledWith('', '_blank')
    await waitFor(() => expect(tab.location.href).toContain('accounts.google.com'))
    expect(tab.opener).toBeNull()
    expect(await screen.findByText('La page ne s’est pas ouverte ? Touche ici')).toBeTruthy()
  })

  it('V0.31.1 : état en direct des boîtes, avec la cause de la panne', async () => {
    ui()
    expect(await screen.findByText('🔴 ESSEC · accès refusé', { exact: false })).toBeTruthy()
    expect(calls.some((c) => c.url.includes('/mail/probe'))).toBe(true)
  })
})
