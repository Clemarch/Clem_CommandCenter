// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { NavProvider } from './nav'
import { FloatingButtons } from './Floating'
import { useBottomBar } from '../lib/chrome'
import { Guard } from '../ui/Guard'

function Bar({ on }: { on: boolean }) { useBottomBar(on); return null }

describe('V0.32 : boutons flottants pendant la saisie', () => {
  afterEach(() => { cleanup() })

  it('toucher un champ (la barre sous « Bonsoir ») ne casse plus l’écran', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    function Page() {
      const [sel, setSel] = useState(false)
      return <><textarea aria-label="champ" /><button onClick={() => setSel((x) => !x)}>sélection</button><Bar on={sel} /><FloatingButtons /></>
    }
    render(<NavProvider><Page /></NavProvider>)
    const field = screen.getByLabelText('champ')
    await act(async () => { field.focus(); await new Promise((r) => setTimeout(r, 10)) })
    await act(async () => { field.blur(); await new Promise((r) => setTimeout(r, 10)) })
    await act(async () => { screen.getByText('sélection').click() })
    await act(async () => { field.focus(); await new Promise((r) => setTimeout(r, 10)) })
    expect(errors.mock.calls.some((c) => String(c[0]).includes('hooks'))).toBe(false)
    expect(screen.getByLabelText('champ')).toBeTruthy()
    errors.mockRestore()
  })

  it('une panne d’un morceau d’interface n’emporte plus tout l’écran', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const Boom = () => { throw new Error('boum') }
    render(<><Guard name="test"><Boom /></Guard><p>reste</p><Guard name="écran" screen><Boom /></Guard></>)
    expect(screen.getByText('reste')).toBeTruthy()
    expect(screen.getByText('Cet écran a rencontré un problème')).toBeTruthy()
    errors.mockRestore()
  })
})
