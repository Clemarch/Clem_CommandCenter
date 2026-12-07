import { describe, expect, it } from 'vitest'
import { pageText, pagesText } from './pdfText'

const item = (str: string, y: number, eol = true) => ({ str, hasEOL: eol, transform: [1, 0, 0, 1, 50, y], height: 10 })

describe('texte d’un PDF (pdf.js)', () => {
  it('une ligne par ligne du PDF, une ligne vide entre deux paragraphes', () => {
    const t = pageText([item('ASIE — LA SUITE', 800), item('Malaisie · Thaïlande', 786), item('du jeudi 3 décembre 2026 au lundi 8 février 2027', 772), item('Réservé : ', 740, false), item('l’hôtel.', 740), item('Maintenant : les trains.', 726)])
    expect(t).toBe('ASIE — LA SUITE\nMalaisie · Thaïlande\ndu jeudi 3 décembre 2026 au lundi 8 février 2027\n\nRéservé : l’hôtel.\nMaintenant : les trains.')
  })
  it('les pages sont séparées par un saut de page', () => {
    expect(pagesText([[item('a', 10)], [item('b', 10)]])).toBe('a\n\fb')
  })
})
