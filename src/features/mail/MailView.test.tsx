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
  let actDone = ['2']
  beforeEach(async () => {
    actDone = ['2']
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
      if (url.includes('/mail/read')) return new Response(JSON.stringify({ ...LIST.messages[1], text: 'Le texte entier du message, bien plus long que l’aperçu.', attachments: [] }))
      if (url.includes('/mail/list')) return new Response(JSON.stringify(LIST))
      if (url.includes('/mail/act') || url.includes('/mail/sender')) return new Response(JSON.stringify({ done: actDone, failed: [] }))
      return new Response('{}')
    }))
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })
  const ui = () => render(<NavProvider><ToastProvider><MailView /></ToastProvider></NavProvider>)

  it('montre chaque message, les compteurs et le ménage par expéditeur', async () => {
    ui()
    expect(await screen.findByText('Votre colis vous attend')).toBeTruthy()
    expect(screen.getByText('3 à traiter · 1 à faire')).toBeTruthy()
    expect(screen.getByText('Ménage rapide')).toBeTruthy()
    expect(screen.getByText('2 messages · zara.com')).toBeTruthy()
  })

  it('V0.34 : toucher une ligne la déplie avec toutes les actions, sans ouvrir le message', async () => {
    ui()
    fireEvent.click(await screen.findByText('Soldes'))
    expect(await screen.findByText('Tâche…')).toBeTruthy()
    // La ligne dépliée vient avant le ménage rapide : sa « Corbeille » est la première de l'écran
    fireEvent.click(screen.getAllByText('Corbeille')[0])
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

  it('V0.34 : « Lire » ouvre le message et charge son texte entier tout seul', async () => {
    ui()
    fireEvent.click(await screen.findByText('Soldes'))
    fireEvent.click(await screen.findByRole('button', { name: 'Lire' }))
    expect(await screen.findByText('Le texte entier du message, bien plus long que l’aperçu.')).toBeTruthy()
    expect(calls.find((c) => c.url.endsWith('/mail/read'))!.body).toEqual({ id: '2' })
    expect(screen.queryByText('Dossier…')).toBeNull()
  })

  it('V0.34 : « Tâche… » envoie l’e-mail à Jarvis avec la consigne', async () => {
    actDone = [] // pas de synchro Jarvis à la suite dans ce test
    ui()
    fireEvent.click(await screen.findByText('Soldes'))
    fireEvent.click(await screen.findByText('Tâche…'))
    fireEvent.change(screen.getByLabelText('Consigne pour la tâche'), { target: { value: 'payer avant le 20' } })
    fireEvent.click(screen.getByText('Créer la tâche'))
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/mail/act'))?.body).toEqual({ ids: ['2'], action: 'analyse', folder: 'crée une tâche à partir de cet e-mail : payer avant le 20' }))
  })

  it('V0.35 : « Attendre… » met le message en attente de réponse jusqu’à la date choisie', async () => {
    ui()
    fireEvent.click(await screen.findByText('Soldes'))
    // V0.39 : les gestes moins courants attendent derrière « Plus »
    fireEvent.click(await screen.findByText('Plus'))
    fireEvent.click(await screen.findByText('Attendre…'))
    fireEvent.click(await screen.findByText('Dans 4 jours'))
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/mail/act'))?.body).toMatchObject({ ids: ['2'], action: 'wait', until: expect.any(String) }))
  })

  it('V0.34 : l’expéditeur a sa fiche (ses derniers e-mails) et le ménage propose Spam', async () => {
    ui()
    fireEvent.click(await screen.findByLabelText('Voir les e-mails de Zara'))
    await waitFor(() => expect(calls.some((c) => c.url.includes('/mail/list?sender=zara.com'))).toBe(true))
    expect(await screen.findByText('Pour tous ses e-mails encore dans ta boîte :')).toBeTruthy()
    fireEvent.click(screen.getAllByText('Spam').at(-1)!)
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/mail/sender'))?.body).toEqual({ sender: 'zara.com', action: 'spam', rule: 'ignore' }))
  })

  it('V0.34 : se désabonner sans « un geste » ouvre la page tout de suite (Safari bloque après une attente)', async () => {
    const open = vi.fn()
    vi.stubGlobal('open', open)
    ui()
    await screen.findByText('Ménage rapide')
    fireEvent.click(screen.getByText('Désabonner'))
    expect(open).toHaveBeenCalledWith('https://zara.com/unsub', '_blank', 'noopener')
  })

  it('ménage par expéditeur : corbeille + mis de côté à l’avenir', async () => {
    ui()
    await screen.findByText('Ménage rapide')
    // Aucune ligne dépliée : la première « Corbeille » de l'écran est celle du ménage rapide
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

  it('V0.32 : filtre par boîte et aide sur les boutons', async () => {
    ui()
    expect(await screen.findByText('Votre colis vous attend')).toBeTruthy()
    // Filtre : la liste est redemandée pour cette boîte seulement
    fireEvent.click(await screen.findByRole('tab', { name: /^ESSEC/ }))
    await waitFor(() => expect(calls.some((c) => c.url.includes('acc=g%3Amoi%40essec.edu'))).toBe(true))
    // Aide sur les boutons
    fireEvent.click(screen.getByLabelText('Quel bouton choisir ?'))
    expect(await screen.findByText('Masquer ou Spam ?', { exact: false })).toBeTruthy()
  })

  it('V0.33 : « Reporter » remet le message à la date choisie', async () => {
    ui()
    fireEvent.click(await screen.findByText('Soldes'))
    // V0.39 : les gestes moins courants attendent derrière « Plus »
    fireEvent.click(await screen.findByText('Plus'))
    fireEvent.click(await screen.findByText('Reporter…'))
    fireEvent.click(await screen.findByText('Dans une semaine'))
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/mail/act'))?.body).toMatchObject({ ids: ['2'], action: 'snooze', until: expect.any(String) }))
  })

  it('V0.32 : balayer une ligne vers la gauche l’archive', async () => {
    ui()
    const line = await screen.findByText('Votre colis vous attend')
    // V0.34 : le fond coloré ne doit jamais recouvrir la ligne (il avalait les appuis : plus d'ouverture ni de balayage)
    for (const bg of document.querySelectorAll('div[aria-hidden].absolute')) expect(bg.className).toContain('pointer-events-none')
    const target = line.closest('div[style]') ?? line
    fireEvent.touchStart(target, { touches: [{ clientX: 300, clientY: 10 }] })
    fireEvent.touchMove(target, { touches: [{ clientX: 120, clientY: 12 }] })
    fireEvent.touchEnd(target, { touches: [] })
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/mail/act'))?.body).toEqual({ ids: ['1'], action: 'archive' }))
  })
})

describe('V0.32 : boîte vide', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })
  it('tout est traité : récupère tout seul les e-mails plus anciens', async () => {
    A.useDb(db)
    await db.delete(); await db.open(); await seed(db)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    const urls: string[] = []
    let older = false
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(url)
      if (url.includes('/mail/status') || url.includes('/mail/probe')) return new Response(JSON.stringify({ configured: true, boxes: [{ key: 'imap', box: 'La Poste', read: 0, kept: 0, aside: 0, state: 'ok' }] }))
      if (url.includes('/mail/older')) { older = true; return new Response(JSON.stringify({ added: 1, more: true, boxes: [{ box: 'La Poste', added: 1, more: true }] })) }
      if (url.includes('/mail/list')) {
        const list = older ? { ...LIST, messages: [msg('9', { subject: 'Vieux message', kind: 'jarvis' })], counts: { todo: 1, important: 0, aside: 0, done: 0, all: 1 } } : { ...LIST, messages: [], senders: [], counts: { todo: 0, important: 0, aside: 0, done: 4, all: 4 } }
        return new Response(JSON.stringify(list))
      }
      return new Response('{}')
    }))
    render(<NavProvider><ToastProvider><MailView /></ToastProvider></NavProvider>)
    expect(await screen.findByText('Vieux message', {}, { timeout: 3000 })).toBeTruthy()
    expect(urls.filter((u) => u.includes('/mail/older'))).toHaveLength(1)
  })
})

