// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider, useToast } from './Toast'

let api: ReturnType<typeof useToast>
function Grab() { api = useToast(); return null }

describe('V0.42 : une annonce de fond n’écrase pas un Annuler', () => {
  afterEach(() => { vi.useRealTimers(); cleanup() })

  it('attend que le bandeau avec Annuler disparaisse, puis s’affiche', async () => {
    vi.useFakeTimers()
    render(<ToastProvider><Grab /></ToastProvider>)
    act(() => api.show('Tâche créée', { undo: () => {} }))
    act(() => api.show('Plan du jour prêt', { later: true }))
    expect(screen.getByRole('status').textContent).toContain('Tâche créée')
    expect(screen.getByRole('button', { name: 'Annuler' })).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(6000) })
    await act(async () => { vi.advanceTimersByTime(300) })
    expect(screen.getByRole('status').textContent).toContain('Plan du jour prêt')
  })

  it('un Annuler montré pendant la discussion revient après sa fermeture', async () => {
    vi.useFakeTimers()
    const sheet = document.createElement('div')
    sheet.setAttribute('role', 'dialog')
    document.body.append(sheet)
    render(<ToastProvider><Grab /></ToastProvider>)
    act(() => api.show('Tâche créée', { undo: () => {} }))
    await act(async () => { vi.advanceTimersByTime(20_000) })
    // Effacé pendant que la discussion reste ouverte (elle montre déjà son propre Annuler)
    expect(screen.queryByRole('button', { name: 'Annuler' })).toBeNull()
    sheet.remove()
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(screen.getByRole('button', { name: 'Annuler' })).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(3000) })
    expect(screen.getByRole('button', { name: 'Annuler' })).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(4000) })
    expect(screen.queryByRole('button', { name: 'Annuler' })).toBeNull()
  })

  it('une action de toi remplace toujours le bandeau', () => {
    render(<ToastProvider><Grab /></ToastProvider>)
    act(() => api.show('Tâche créée', { undo: () => {} }))
    act(() => api.show('Archivé'))
    expect(screen.getByRole('status').textContent).toContain('Archivé')
  })
})
