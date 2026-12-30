// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { db } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../../domain/actions'
import { NavProvider } from '../../app/nav'
import { ToastProvider } from '../../ui/Toast'
import { ListView } from './ListView'

describe('écran Liste (interface)', () => {
  let id: string
  beforeEach(async () => {
    A.useDb(db)
    await db.delete()
    await db.open()
    await seed(db)
    id = await A.createList('Cadeaux')
    await A.addListItem(id, 'Un livre', { kind: 'book', summary: 'Roman de 2026' })
    await A.addListItem(id, 'https://example.com/sac', { kind: 'link', url: 'https://example.com/sac' })
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })
  const ui = () => render(<NavProvider><ToastProvider><ListView id={id} /></ToastProvider></NavProvider>)

  it('affiche les items riches : le résumé reste derrière une petite icône', async () => {
    ui()
    expect(await screen.findByText('Un livre')).toBeTruthy()
    expect(screen.queryByText('Roman de 2026')).toBeNull()
    expect(screen.getAllByLabelText('Plus d’infos à l’intérieur')).toHaveLength(1)
    fireEvent.click(screen.getByText('Un livre'))
    expect(await screen.findByDisplayValue('Roman de 2026')).toBeTruthy()
    expect(screen.getByText('2 à faire')).toBeTruthy()
  })

  it('V0.81 : nom, détails et lien se modifient, et sont gardés sans rien valider', async () => {
    ui()
    fireEvent.click(await screen.findByText('Un livre'))
    fireEvent.change(await screen.findByLabelText('Nom'), { target: { value: 'Colorier les Alpes' } })
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Collé depuis la note\n- papier cartonné' } })
    fireEvent.change(screen.getByLabelText('Lien'), { target: { value: 'instagram.com/reel/Abc' } })
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(async () => expect((await db.listItems.filter((i) => i.text === 'Colorier les Alpes').first())).toMatchObject({ notes: 'Collé depuis la note\n- papier cartonné', url: 'https://instagram.com/reel/Abc', summary: 'Roman de 2026' }))
  })

  it('partage : sans boîte aux lettres, dit quoi faire', async () => {
    ui()
    fireEvent.click(await screen.findByText('Créer le lien'))
    await waitFor(() => expect(screen.getByText(/branche d’abord la boîte aux lettres/)).toBeTruthy())
  })

  it('partage : crée le lien puis propose de l’arrêter', async () => {
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"id":"AbCdEfGhIjKlMnOpQrStUvWx"}')))
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => {}) }, configurable: true })
    ui()
    fireEvent.click(await screen.findByText('Créer le lien'))
    expect(await screen.findByText('Arrêter')).toBeTruthy()
    expect(screen.getByText(/Partagée en lecture seule/)).toBeTruthy()
    expect((await db.lists.get(id))!.shareId).toBe('AbCdEfGhIjKlMnOpQrStUvWx')
  })
})
