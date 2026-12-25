import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { fileText, mimeOf } from '../src/lib/fileText'

/** Une petite archive ZIP, comme en écrivent Word ou Wallet. */
function zip(files: Record<string, string>): Blob {
  const parts: Buffer[] = []
  const dir: Buffer[] = []
  let at = 0
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), raw = Buffer.from(text), data = deflateRawSync(raw)
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(8, 8); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(n.length, 26)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42)
    parts.push(head, n, data); dir.push(c, n)
    at += 30 + n.length + data.length
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16)
  return new Blob([new Uint8Array(Buffer.concat([...parts, d, end]))])
}

describe('V0.71 : le texte de tout document, lu sur l’iPhone', () => {
  it('Word : paragraphes, tabulations et tableaux', async () => {
    const x = '<w:document><w:p><w:r><w:t>Contrat</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve">n° 12 &amp; suite</w:t></w:r></w:p><w:p><w:t>L&#8217;échéance</w:t></w:p></w:document>'
    expect(await fileText(zip({ 'word/document.xml': x }), 'a.docx')).toBe('Contrat\tn° 12 & suite\nL’échéance')
  })
  it('Excel : textes partagés, nombres et vraies dates', async () => {
    expect(await fileText(zip({
      'xl/sharedStrings.xml': '<sst><si><t>Loyer</t></si></sst>',
      'xl/styles.xml': '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
      'xl/worksheets/sheet1.xml': '<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="1"><v>46387</v></c><c r="C1"><v>820.5</v></c></row></sheetData>',
    }), 'a.xlsx')).toBe('Loyer | 31/12/2026 | 820.5')
  })
  it('billet Wallet : trajet, date et place', async () => {
    const t = await fileText(zip({ 'pass.json': JSON.stringify({ organizationName: 'Compagnie', description: 'Vol', relevantDate: '2026-12-27T09:45+07:00', boardingPass: { primaryFields: [{ label: 'De', value: 'BKK' }], auxiliaryFields: [{ label: 'Siège', value: '12A' }] } }) }), 'vol.pkpass')
    expect(t).toBe('Carte d’embarquement\nCompagnie\nVol\nDate : 27/12/2026 09:45\nDe : BKK\nSiège : 12A')
  })
  it('calendrier, page, RTF, texte ; format inconnu : rien, sans erreur', async () => {
    expect(await fileText(new Blob(['BEGIN:VEVENT\r\nDTSTART;TZID=X:20261227T080000\r\nDTEND:20261227T093000\r\nSUMMARY:Bus\\, gare\r\nEND:VEVENT']), 'a.ics')).toBe('27/12/2026 08:00 - 09:30 Bus, gare')
    expect(await fileText(new Blob(['<style>x</style><p>Un</p><p>Deux</p>']), 'a.html')).toBe('Un\nDeux')
    expect(await fileText(new Blob(["{\\rtf1{\\fonttbl{\\f0 Arial;}}\\f0 R\\'e9servation\\par Oui}"]), 'a.rtf')).toBe('Réservation\nOui')
    expect(await fileText(new Blob(['a;b']), 'a.csv')).toBe('a;b')
    expect(await fileText(new Blob(['\0\0']), 'a.dwg')).toBe('')
    expect(mimeOf('application/octet-stream', 'x.pdf')).toBe('application/pdf')
  })
})
