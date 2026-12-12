// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { db } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../../domain/actions'
import { NavProvider } from '../../app/nav'
import { ToastProvider } from '../../ui/Toast'
import { SearchView } from './SearchView'

const ui = (q?: string) => render(<NavProvider><ToastProvider><SearchView initial={q} /></ToastProvider></NavProvider>)

describe('écran Rechercher (interface)', () => {
  beforeEach(async () => {
    A.useDb(db)
    await db.delete()
    await db.open()
    await seed(db)
    const l = await A.createList('Recommandations Thaïlande')
    await A.addListItem(l, 'Khao Soi Khun Yai', { kind: 'place', summary: 'Le meilleur khao soi de Chiang Mai', info: { address: 'Sriphum Road' } })
    await A.captureInbox({ kind: 'text', text: 'Rappeler le plombier pour la fuite', source: 'app' })
  })
  afterEach(() => cleanup())

  it('trouve un item de liste par son adresse, avec un extrait', async () => {
    ui('sriphum')
    expect(await screen.findByText('Khao Soi Khun Yai')).toBeTruthy()
    expect(screen.getByText('Recommandations Thaïlande')).toBeTruthy()
    expect(screen.getByText(/Sriphum Road/)).toBeTruthy()
  })

  it('cherche aussi dans l’Inbox, en tapant', async () => {
    ui()
    fireEvent.change(screen.getByPlaceholderText(/Tout : tâches/), { target: { value: 'plombier' } })
    await waitFor(() => expect(screen.getByText('À ranger (Inbox)')).toBeTruthy())
    expect(screen.getByText('Rappeler le plombier pour la fuite')).toBeTruthy()
  })

  it('dit quand rien ne correspond', async () => {
    ui('zzzz introuvable')
    expect(await screen.findByText('Rien trouvé avec ces mots exacts.')).toBeTruthy()
  })
})
