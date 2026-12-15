import { describe, expect, it } from 'vitest'
import { cleanMailText, htmlToMarkdown, plainSnippet, safeHtml, unwrapUrl } from './mailtext.js'

describe('V0.39 : e-mail lisible', () => {
  it('retrouve la vraie adresse derrière urldefense, Safe Links et Google', () => {
    expect(unwrapUrl('https://urldefense.proofpoint.com/v2/url?u=https-3A__www.essec.edu_fr_cours&d=DwM&c=x')).toBe('https://www.essec.edu/fr/cours')
    expect(unwrapUrl('https://urldefense.com/v3/__https://exemple.fr/a?b=1__;!!abc$')).toBe('https://exemple.fr/a?b=1')
    expect(unwrapUrl('https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fsite.fr%2Fp&data=1')).toBe('https://site.fr/p')
    expect(unwrapUrl('https://www.google.com/url?q=https://x.org/y&sa=D')).toBe('https://x.org/y')
  })

  it('transforme le HTML en markdown : titres, puces, gras, liens courts, sans CSS ni pixel', () => {
    const html = `<html><head><style>.a{color:red}</style></head><body><!--[if mso]><table><![endif]-->
      <h1>Votre commande</h1><p>Bonjour <strong>Clem</strong>,</p>
      <ul><li>Colis n°42</li><li>Livraison mardi</li></ul>
      <a href="https://suivi.colissimo.fr/track?id=42&amp;utm=abc">Suivre mon colis</a>
      <a href="https://www.boutique.fr/tres/long/chemin?x=1"><img src="logo.png" alt=""></a>
      <img src="https://t.fr/pixel.gif" width="1"></body></html>`
    const md = cleanMailText(htmlToMarkdown(html))
    expect(md).toContain('## Votre commande')
    expect(md).toContain('**Clem**')
    expect(md).toContain('- Colis n°42')
    expect(md).toContain('[Suivre mon colis](https://suivi.colissimo.fr/track?id=42&utm=abc)')
    expect(md).toContain('[boutique.fr](https://www.boutique.fr/tres/long/chemin?x=1)')
    expect(md).not.toMatch(/color:red|<|mso/)
  })

  it('nettoie un texte brut : restes de CSS, ancien format « libellé (adresse) », adresses nues', () => {
    const t = 'body { margin:0; }\nfont-family: Arial; color: #333;\nBonjour,\nVoir le cours (https://urldefense.proofpoint.com/v2/url?u=https-3A__moodle.essec.edu_c&d=1)\nhttps://www.exemple.fr/une/adresse/tres/longue?avec=des&parametres=1.\nAdresse : 12 rue X;\n‌ ‌ ‌ ‌'
    const md = cleanMailText(t)
    expect(md).not.toContain('margin')
    expect(md).not.toContain('font-family')
    expect(md).toContain('[Voir le cours](https://moodle.essec.edu/c)')
    expect(md).toContain('[exemple.fr](https://www.exemple.fr/une/adresse/tres/longue?avec=des&parametres=1)')
    expect(md).toContain('Adresse : 12 rue X;')
  })

  it("l'aperçu d'une ligne ne garde que le texte", () => {
    expect(plainSnippet('## Titre\n- point [Suivre](https://a.fr/x) https://b.fr/y **gras** [b.fr](https://b.fr)')).toBe('Titre point Suivre gras')
  })

  it("la version d'origine perd scripts, gestionnaires et liens javascript", () => {
    const h = safeHtml('<p onclick="x()">Hi</p><script>alert(1)</script><a href="javascript:evil()">a</a><a href="https://www.google.com/url?q=https://ok.fr">b</a>')
    expect(h).not.toMatch(/script>|onclick|javascript:/)
    expect(h).toContain('href="https://ok.fr"')
  })
})
