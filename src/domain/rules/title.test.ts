import { describe, expect, it } from 'vitest'
import { essentialTitle } from './title'

describe('titres à l’essentiel (V0.17)', () => {
  it('retire les formules d’amorce et les insistances', () => {
    expect(essentialTitle('Pour fais-moi penser il faut absolument réserver le bateau pour Río Ica')).toBe('Réserver le bateau pour Río Ica')
    expect(essentialTitle('rappelle-moi de payer les impôts, c’est important')).toBe('Payer les impôts')
    expect(essentialTitle('n’oublie pas d’appeler maman stp')).toBe('Appeler maman')
    expect(essentialTitle('il faut que je rende le livre !')).toBe('Il faut que je rende le livre')
    expect(essentialTitle('Je dois envoyer le dossier')).toBe('Envoyer le dossier')
    expect(essentialTitle('penser à acheter des piles')).toBe('Acheter des piles')
    expect(essentialTitle('todo: imprimer billets')).toBe('Imprimer billets')
  })
  it('garde un titre propre et le contexte ajouté par le Cockpit', () => {
    expect(essentialTitle('Appeler le plombier')).toBe('Appeler le plombier')
    expect(essentialTitle('Il faut réserver le bus — Río Ica, jeu. 3 déc.')).toBe('Réserver le bus — Río Ica, jeu. 3 déc.')
    expect(essentialTitle('Faire les courses')).toBe('Faire les courses')
    expect(essentialTitle('Réserver le bain du mer. 9 déc.')).toBe('Réserver le bain du mer. 9 déc.')
    expect(essentialTitle('Appeler la banque.')).toBe('Appeler la banque')
    expect(essentialTitle('Il faut')).toBe('Il faut')
  })
})
