// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MailBody, originalDoc, splitQuoted } from './MailBody'

afterEach(cleanup)

describe('V0.39 : corps d’un e-mail', () => {
  it('met en forme le texte : titres, puces, liens courts ; la partie citée se replie', () => {
    const text = '## Votre colis\nBonjour,\n- Retrait **avant le 21**\n[Suivre mon colis](https://suivi.fr/x?id=1)\n\nLe lun. 14 déc. 2026, Zoé <z@x.fr> a écrit :\n> ancien message'
    render(<MailBody text={text} />)
    expect(screen.getByRole('heading', { name: 'Votre colis' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Suivre mon colis' }).getAttribute('href')).toBe('https://suivi.fr/x?id=1')
    expect(screen.queryByText('ancien message')).toBeNull()
    fireEvent.click(screen.getByText('… message cité'))
    expect(screen.getByText(/ancien message/)).toBeTruthy()
  })

  it('montre l’original dans un cadre sans script, images bloquées par défaut', () => {
    render(<MailBody text="Bonjour" html="<p>Bonjour <img src='https://t.fr/p.gif'></p>" />)
    fireEvent.click(screen.getByRole('tab', { name: 'Original' }))
    const frame = screen.getByTitle("Message d'origine")
    expect(frame.getAttribute('sandbox')).not.toContain('allow-scripts')
    expect(frame.getAttribute('srcdoc')).toContain("img-src data:;")
    fireEvent.click(screen.getByText('Afficher les images'))
    expect(screen.getByTitle("Message d'origine").getAttribute('srcdoc')).toContain('img-src https:')
  })

  it('coupe au début de la citation, pas avant 40 signes', () => {
    expect(splitQuoted('Court\n> a\n> b').quoted).toBe('')
    expect(splitQuoted(`${'x'.repeat(50)}\n> a\n> b`).quoted).toBe('> a\n> b')
    expect(originalDoc('<p>x</p>', false)).toContain('<base target="_blank">')
  })
})
