import { describe, expect, it } from 'vitest'
import { copyText, firstLine, parseBlocks, parseInline, plainText, toggleCheckAt } from './markdown'
import { applyFormat, continueList } from './mdEdit'
import { extractActions } from '../domain/rules/notes'

describe('parseBlocks', () => {
  it('garde une note en texte brut lisible (une ligne = une ligne)', () => {
    const b = parseBlocks('Bonjour\nla suite\n\nAutre paragraphe')
    expect(b.map((x) => x.type)).toEqual(['paragraph', 'blank', 'paragraph'])
    expect(b[0]).toMatchObject({ lines: ['Bonjour', 'la suite'] })
  })

  it('reconnaît les puces « • » des carnets de voyage', () => {
    const b = parseBlocks('Jour férié.\n• Maintenant : le pass JR\n• Plus tard')
    expect(b.filter((x) => x.type === 'item')).toHaveLength(2)
  })

  it('titres, listes, cases, citation, séparateur, code', () => {
    const b = parseBlocks('# Un\n## Deux\n### Trois\n- a\n  - b\n1. c\n- [ ] d\n- [x] e\n> 💡 astuce\n---\n```\ncode\n```')
    expect(b.map((x) => x.type)).toEqual(['heading', 'heading', 'heading', 'item', 'item', 'item', 'item', 'item', 'quote', 'divider', 'code'])
    expect(b[4]).toMatchObject({ indent: 1, kind: 'bullet' })
    expect(b[6]).toMatchObject({ kind: 'check', checked: false, text: 'd', line: 6 })
    expect(b[7]).toMatchObject({ kind: 'check', checked: true })
    expect(b[8]).toMatchObject({ callout: '💡', lines: ['astuce'] })
  })

  it('tableau', () => {
    const [t] = parseBlocks('| A | B |\n|---|:-:|\n| 1 | 2 |\n| 3 |')
    expect(t).toMatchObject({ type: 'table', head: ['A', 'B'], rows: [['1', '2'], ['3']], align: ['left', 'center'] })
  })

  it('bloc repliable avec contenu indenté, lignes vides comprises', () => {
    const b = parseBlocks('▸ Détails\n  - x\n\n  suite\nhors bloc')
    expect(b[0]).toMatchObject({ type: 'toggle', title: 'Détails', open: false })
    const kids = (b[0] as { children: { type: string; line: number }[] }).children
    expect(kids.map((k) => k.type)).toEqual(['item', 'blank', 'paragraph'])
    expect(kids[0].line).toBe(1)
    expect(b[1]).toMatchObject({ type: 'paragraph', lines: ['hors bloc'] })
    expect(parseBlocks('▾ Ouvert')[0]).toMatchObject({ open: true })
  })
})

describe('parseInline', () => {
  it('gras, italique, barré, surligné, code, liens', () => {
    expect(parseInline('a **b** *c* ~~d~~ ==e== `f`').map((x) => x.t)).toEqual(['text', 'b', 'text', 'i', 'text', 's', 'text', 'mark', 'text', 'code'])
    expect(parseInline('[site](https://ex.com) et https://a.fr/x.')).toMatchObject([{ t: 'link', href: 'https://ex.com' }, { t: 'text', v: ' et ' }, { t: 'link', href: 'https://a.fr/x' }, { t: 'text', v: '.' }])
  })
  it('ne casse pas le texte ordinaire', () => {
    expect(parseInline('2 * 3 = 6 et nom_de_fichier')).toEqual([{ t: 'text', v: '2 * 3 = 6 et nom_de_fichier' }])
  })
})

describe('plainText / firstLine', () => {
  it('retire les marques pour les aperçus', () => {
    expect(firstLine('\n# **Japon** 2027\n- a')).toBe('Japon 2027')
    expect(plainText('- [ ] pain\n- [x] lait\n| A | B |\n|---|---|\n| 1 | 2 |')).toBe('☐ pain\n☑ lait\nA · B\n1 · 2')
  })
})

describe('toggleCheckAt', () => {
  it('coche la bonne ligne seulement', () => {
    expect(toggleCheckAt('- [ ] a\n- [ ] b', 1)).toBe('- [ ] a\n- [x] b')
    expect(toggleCheckAt('- [x] a', 0)).toBe('- [ ] a')
  })
})

describe('applyFormat', () => {
  it('entoure et retire le gras', () => {
    const r = applyFormat('un mot ici', 3, 6, 'bold')
    expect(r).toMatchObject({ value: 'un **mot** ici', start: 5, end: 8 })
    expect(applyFormat(r.value, r.start, r.end, 'bold').value).toBe('un mot ici')
  })
  it('titre : remplace la marque précédente, et se retire', () => {
    expect(applyFormat('- truc', 2, 2, 'h2').value).toBe('## truc')
    expect(applyFormat('## truc', 4, 4, 'h2').value).toBe('truc')
  })
  it('liste numérotée sur plusieurs lignes', () => {
    expect(applyFormat('a\nb\nc', 0, 5, 'number').value).toBe('1. a\n2. b\n3. c')
  })
  it('case à cocher puis tableau', () => {
    expect(applyFormat('pain', 4, 4, 'check')).toMatchObject({ value: '- [ ] pain', start: 10 })
    expect(applyFormat('x', 1, 1, 'table').value.startsWith('x\n\n| Colonne')).toBe(true)
  })
})

describe('continueList', () => {
  it('continue puces, cases et numéros ; sort sur ligne vide', () => {
    expect(continueList('- a', 3)?.value).toBe('- a\n- ')
    expect(continueList('- [x] a', 7)?.value).toBe('- [x] a\n- [ ] ')
    expect(continueList('3. a', 4)?.value).toBe('3. a\n4. ')
    expect(continueList('- a\n- ', 6)?.value).toBe('- a\n')
    expect(continueList('texte', 5)).toBeNull()
    expect(continueList('▸ Titre', 7)?.value).toBe('▸ Titre\n  ')
  })
})

describe('extractActions et mise en forme', () => {
  it('ignore les titres, lit le texte sans marques', () => {
    const now = new Date('2026-12-07T10:00:00')
    expect(extractActions('## Préparer le voyage', now)).toEqual([])
    expect(extractActions('- [ ] **Appeler** le garage', now).map((a) => a.title)).toEqual(['Appeler le garage'])
  })
})

describe('mise en forme imbriquée : jamais de boucle sans fin (V0.17)', () => {
  it('« **hello** », un lien ou du code dans du gras, des marques en rafale', () => {
    expect(plainText('**hôtel à Río Ica** et _chambre **haute**_')).toBe('hôtel à Río Ica et chambre haute')
    expect(plainText('==**https://booking.com**==')).toBe('booking.com')
    expect(plainText('~~`code` hier~~')).toBe('code hier')
    for (const c of ['~', '*', '_', '=', '`', '[', 'h']) {
      const t = performance.now()
      plainText(c.repeat(3000))
      expect(performance.now() - t).toBeLessThan(2000)
    }
  })
})

describe('copier une note en texte simple (V0.75)', () => {
  it('garde la structure lisible, retire les marques', () => {
    expect(copyText('# Tonkin\n\nDe **Cuzco** à _Machu Picchu_.\n\n- [x] Visa\n- [ ] Bus\n- sac\n  - pluie\n\n1. un\n2. deux')).toBe('Tonkin\n\nDe Cuzco à Machu Picchu.\n\n☑ Visa\n☐ Bus\n• sac\n  • pluie\n\n1. un\n2. deux')
  })
  it('un lien garde son adresse complète, un tableau reste lisible', () => {
    expect(copyText('Voir [le site](https://example.com/a/b?c=1)')).toBe('Voir le site (https://example.com/a/b?c=1)')
    expect(copyText('https://example.com/a')).toBe('https://example.com/a')
    expect(copyText('| Jour | Ville |\n|---|---|\n| 1 | **Ilo** |')).toBe('Jour · Ville\n1 · Ilo')
  })
})
