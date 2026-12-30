// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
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

describe('V0.81 : les messages gênent moins', () => {
  afterEach(() => { vi.useRealTimers(); cleanup() })
  const show = (message: string, opts?: Parameters<typeof api.show>[1]) => { vi.useFakeTimers(); render(<ToastProvider><Grab /></ToastProvider>); act(() => api.show(message, opts)) }
  const drag = (dx: number, dy: number) => {
    const el = screen.getByRole('status').firstElementChild!
    fireEvent.pointerDown(el, { pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(el, { pointerId: 1, clientX: 100 + dx, clientY: 100 + dy })
    fireEvent.pointerUp(el, { pointerId: 1, clientX: 100 + dx, clientY: 100 + dy })
  }

  it('5 secondes au plus, même pour un long message', async () => {
    show('Un très long message. '.repeat(20), { undo: () => {} })
    await act(async () => { vi.advanceTimersByTime(4900) })
    expect(screen.queryByRole('status')).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(200) })
    expect(screen.queryByRole('status')).toBeNull()
  })
  it.each([[-80, 0], [80, 0], [0, 80]])('glissé de %i, %i : il part, sans rien annuler', (dx, dy) => {
    const undo = vi.fn()
    show('Tâche créée', { undo })
    drag(dx, dy)
    expect(screen.queryByRole('status')).toBeNull()
    expect(undo).not.toHaveBeenCalled()
  })
  it('un petit mouvement le laisse en place, puis il s’efface seul', async () => {
    show('Tâche créée', { undo: () => {} })
    drag(20, 0)
    drag(0, -80)
    expect(screen.queryByRole('status')).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(4100) })
    expect(screen.queryByRole('status')).toBeNull()
  })
  it('déplié pour être lu, il attend', async () => {
    show('Un message à lire en entier')
    fireEvent.click(screen.getByText('Un message à lire en entier'))
    await act(async () => { vi.advanceTimersByTime(20_000) })
    expect(screen.queryByRole('status')).toBeTruthy()
  })
})
