/**
 * Texte d'un PDF, ligne par ligne, à partir des morceaux que pdf.js donne pour chaque page.
 * On garde ce dont la lecture des carnets a besoin : une ligne par ligne du PDF, une ligne vide
 * entre deux paragraphes (écart vertical plus grand qu'un interligne), un saut de page (\f) entre les pages.
 */
export interface PdfTextItem {
  str: string
  hasEOL?: boolean
  /** [a, b, c, d, x, y] : y est la position verticale (vers le haut). */
  transform?: number[]
  height?: number
}

interface Line { text: string; y?: number; h?: number }

function linesOf(items: PdfTextItem[]): Line[] {
  const out: Line[] = []
  let cur: Line = { text: '' }
  for (const it of items) {
    if (typeof it.str !== 'string') continue
    if (cur.y === undefined && it.str.trim()) { cur.y = it.transform?.[5]; cur.h = it.height }
    cur.text += it.str
    if (it.hasEOL) { out.push(cur); cur = { text: '' } }
  }
  if (cur.text.trim()) out.push(cur)
  return out
}

export function pageText(items: PdfTextItem[]): string {
  const lines = linesOf(items)
  // Interligne habituel de la page : l'écart le plus fréquent entre deux lignes
  const gaps: number[] = []
  for (let i = 1; i < lines.length; i++) {
    const a = lines[i - 1].y
    const b = lines[i].y
    if (a !== undefined && b !== undefined && a > b) gaps.push(Math.round(a - b))
  }
  const counts = new Map<number, number>()
  for (const g of gaps) counts.set(g, (counts.get(g) ?? 0) + 1)
  const usual = [...counts.entries()].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0]?.[0]
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const prev = lines[i - 1]
    const l = lines[i]
    if (prev && usual && prev.y !== undefined && l.y !== undefined && prev.y - l.y > usual * 1.45) out.push('')
    out.push(l.text.replace(/\s+$/, ''))
  }
  return out.join('\n')
}

export const pagesText = (pages: PdfTextItem[][]): string => pages.map(pageText).join('\n\f')
