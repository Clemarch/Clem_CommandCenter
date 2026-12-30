// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { haptic } from './haptic'

describe('V0.41 : retour haptique', () => {
  afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = '' })

  it('vibre sur Android', () => {
    const vibrate = vi.fn(() => true)
    vi.stubGlobal('navigator', { ...navigator, vibrate })
    haptic(12)
    expect(vibrate).toHaveBeenCalledWith(12)
  })

  it('sur iPhone, bascule un interrupteur natif invisible (un seul)', () => {
    vi.stubGlobal('navigator', { ...navigator, vibrate: undefined })
    haptic(); haptic()
    const inputs = document.querySelectorAll('label[aria-hidden] input[switch]')
    expect(inputs).toHaveLength(1)
    expect((inputs[0] as HTMLInputElement).checked).toBe(false)
  })

  it('le clic interne ne remonte pas à la page (aucun menu ne se ferme)', () => {
    vi.stubGlobal('navigator', { ...navigator, vibrate: undefined })
    const seen = vi.fn()
    document.addEventListener('click', seen)
    haptic()
    document.removeEventListener('click', seen)
    expect(seen).not.toHaveBeenCalled()
  })

  it('ne vole pas le clavier pendant une saisie', () => {
    vi.stubGlobal('navigator', { ...navigator, vibrate: undefined })
    const t = document.createElement('textarea')
    document.body.append(t); t.focus()
    haptic()
    expect(document.querySelector('input[switch]')).toBeNull()
    expect(document.activeElement).toBe(t)
  })
})
