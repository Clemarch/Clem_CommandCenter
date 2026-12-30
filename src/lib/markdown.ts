/**
 * Mise en forme des notes, façon Notion, stockée en markdown simple.
 *
 * Le texte reste lisible tel quel (export, Jarvis, recherche) ; seules ces marques sont reconnues :
 *   # Titre 1 · ## Titre 2 · ### Titre 3
 *   **gras** · *italique* · ~~barré~~ · ==surligné== · `code` · [lien](https://…)
 *   - puce (ou • / *) · 1. liste numérotée · - [ ] case · - [x] case cochée
 *   > citation (> 💡 … = encadré) · --- séparateur · ``` bloc de code
 *   | tableau | en | colonnes |  (2e ligne |---|---|)
 *   ▸ Bloc repliable (fermé)  /  ▾ Bloc repliable (ouvert) : le contenu est indenté de 2 espaces dessous.
 *
 * Une note en texte brut s'affiche comme avant : chaque ligne garde son retour à la ligne.
 */

export type Block =
  | { type: 'heading'; level: 1 | 2 | 3; text: string; line: number }
  | { type: 'paragraph'; lines: string[]; line: number }
  | { type: 'item'; kind: 'bullet' | 'number' | 'check'; indent: number; text: string; checked?: boolean; num?: number; line: number }
  | { type: 'quote'; lines: string[]; callout?: string; line: number }
  | { type: 'divider'; line: number }
  | { type: 'code'; text: string; line: number }
  | { type: 'table'; head: string[]; rows: string[][]; align: ('left' | 'center' | 'right')[]; line: number }
  | { type: 'toggle'; title: string; open: boolean; children: Block[]; line: number }
  | { type: 'blank'; line: number }

interface Line { text: string; n: number }

const HEADING = /^(#{1,3})\s+(.*)$/
const ITEM = /^(\s*)(?:([-*•])|(\d+)[.)])\s+(.*)$/
const CHECK = /^\[( |x|X)\]\s*(.*)$/
const TOGGLE = /^([▸▾▶▼])\s*(.*)$/
const DIVIDER = /^(?:-{3,}|\*{3,}|_{3,}|—{2,})$/
const TABLE_ROW = /^\s*\|.*\|\s*$/
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
const EMOJI_START = /^(\p{Extended_Pictographic}️?)\s*(.*)$/u

const indentOf = (s: string) => {
  const m = s.match(/^[ \t]*/)![0]
  return m.replace(/\t/g, '  ').length
}

export function splitRow(row: string): string[] {
  const s = row.trim().replace(/^\|/, '').replace(/\|$/, '')
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
}

/** Découpe le texte en blocs ; chaque bloc garde le numéro de sa ligne d'origine (pour cocher une case en lecture). */
export function parseBlocks(src: string): Block[] {
  return parseLines(src.replace(/\r\n?/g, '\n').split('\n').map((text, n) => ({ text, n })))
}

function parseLines(lines: Line[]): Block[] {
  const out: Block[] = []
  let i = 0
  while (i < lines.length) {
    const { text, n } = lines[i]
    const t = text.trim()

    if (!t) { out.push({ type: 'blank', line: n }); i++; continue }

    if (t.startsWith('```')) {
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i].text.trim().startsWith('```')) body.push(lines[i++].text)
      i++ // ``` de fermeture (ou fin)
      out.push({ type: 'code', text: body.join('\n'), line: n })
      continue
    }

    const tg = t.match(TOGGLE)
    if (tg && indentOf(text) === 0) {
      const base = indentOf(text)
      const kids: Line[] = []
      i++
      while (i < lines.length) {
        const l = lines[i]
        if (l.text.trim() === '') {
          // une ligne vide reste dans le bloc si la suite est encore indentée
          let j = i
          while (j < lines.length && lines[j].text.trim() === '') j++
          if (j < lines.length && indentOf(lines[j].text) > base) { kids.push(...lines.slice(i, j).map((x) => ({ text: '', n: x.n }))); i = j; continue }
          break
        }
        if (indentOf(l.text) <= base) break
        kids.push({ text: dedent(l.text, 2), n: l.n })
        i++
      }
      out.push({ type: 'toggle', title: tg[2], open: tg[1] === '▾' || tg[1] === '▼', children: parseLines(kids), line: n })
      continue
    }

    const h = t.match(HEADING)
    if (h && indentOf(text) === 0) { out.push({ type: 'heading', level: h[1].length as 1 | 2 | 3, text: h[2], line: n }); i++; continue }

    if (DIVIDER.test(t)) { out.push({ type: 'divider', line: n }); i++; continue }

    if (TABLE_ROW.test(text) && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1].text) && lines[i + 1].text.includes('|')) {
      const head = splitRow(text)
      const align = splitRow(lines[i + 1].text).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left') as 'left' | 'center' | 'right')
      const rows: string[][] = []
      i += 2
      while (i < lines.length && TABLE_ROW.test(lines[i].text)) rows.push(splitRow(lines[i++].text))
      out.push({ type: 'table', head, rows, align, line: n })
      continue
    }

    const it = text.match(ITEM)
    if (it) {
      const indent = Math.floor(indentOf(it[1]) / 2)
      const rest = it[4]
      const ck = it[2] ? rest.match(CHECK) : null
      if (ck) out.push({ type: 'item', kind: 'check', indent, checked: ck[1] !== ' ', text: ck[2], line: n })
      else if (it[3]) out.push({ type: 'item', kind: 'number', indent, num: Number(it[3]), text: rest, line: n })
      else out.push({ type: 'item', kind: 'bullet', indent, text: rest, line: n })
      i++
      continue
    }
    // « [ ] truc » sans tiret : case aussi
    const bareCheck = t.match(CHECK)
    if (bareCheck && t.startsWith('[')) { out.push({ type: 'item', kind: 'check', indent: 0, checked: bareCheck[1] !== ' ', text: bareCheck[2], line: n }); i++; continue }

    if (t.startsWith('>')) {
      const q: string[] = []
      while (i < lines.length && lines[i].text.trim().startsWith('>')) q.push(lines[i++].text.trim().replace(/^>\s?/, ''))
      const em = q[0]?.match(EMOJI_START)
      if (em) out.push({ type: 'quote', lines: [em[2], ...q.slice(1)], callout: em[1], line: n })
      else out.push({ type: 'quote', lines: q, line: n })
      continue
    }

    // Paragraphe : lignes consécutives « ordinaires » (les retours à la ligne sont gardés)
    const para: string[] = []
    while (i < lines.length) {
      const l = lines[i].text
      if (!l.trim() || (para.length && startsBlock(l))) break
      para.push(l)
      i++
    }
    out.push({ type: 'paragraph', lines: para, line: n })
  }
  return out
}

function startsBlock(l: string): boolean {
  const t = l.trim()
  const top = indentOf(l) === 0
  return t.startsWith('```') || t.startsWith('>') || DIVIDER.test(t) || ITEM.test(l) || TABLE_ROW.test(l) || (top && (HEADING.test(t) || TOGGLE.test(t))) || (t.startsWith('[') && CHECK.test(t))
}

function dedent(s: string, by: number): string {
  let k = 0
  let j = 0
  while (j < s.length && k < by && (s[j] === ' ' || s[j] === '\t')) { k += s[j] === '\t' ? 2 : 1; j++ }
  return s.slice(j)
}

// ---------- En ligne ----------

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'b' | 'i' | 's' | 'mark'; c: Inline[] }
  | { t: 'code'; v: string }
  | { t: 'link'; href: string; c: Inline[] }

const INLINE_RULES: { re: RegExp; make: (m: RegExpExecArray) => Inline }[] = [
  { re: /`([^`]+)`/y, make: (m) => ({ t: 'code', v: m[1] }) },
  { re: /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/y, make: (m) => ({ t: 'link', href: m[2], c: parseInline(m[1]) }) },
  { re: /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)])/y, make: (m) => ({ t: 'link', href: m[1], c: [{ t: 'text', v: shortUrl(m[1]) }] }) },
  { re: /\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*/y, make: (m) => ({ t: 'b', c: parseInline(m[1]) }) },
  { re: /__(?=\S)([\s\S]+?)(?<=\S)__/y, make: (m) => ({ t: 'b', c: parseInline(m[1]) }) },
  { re: /~~(?=\S)([\s\S]+?)(?<=\S)~~/y, make: (m) => ({ t: 's', c: parseInline(m[1]) }) },
  { re: /==(?=\S)([\s\S]+?)(?<=\S)==/y, make: (m) => ({ t: 'mark', c: parseInline(m[1]) }) },
  { re: /\*(?=[^\s*])([^*]+?)(?<=\S)\*/y, make: (m) => ({ t: 'i', c: parseInline(m[1]) }) },
  { re: /(?<![\p{L}\p{N}])_(?=[^\s_])([^_]+?)(?<=\S)_(?![\p{L}\p{N}])/uy, make: (m) => ({ t: 'i', c: parseInline(m[1]) }) },
]

function shortUrl(u: string): string {
  const s = u.replace(/^https?:\/\/(www\.)?/, '')
  return s.length > 40 ? `${s.slice(0, 38)}…` : s
}

export function parseInline(s: string): Inline[] {
  const out: Inline[] = []
  let buf = ''
  let i = 0
  outer: while (i < s.length) {
    const ch = s[i]
    if (ch === '\\' && i + 1 < s.length && /[*_~=`[\]|\\#>-]/.test(s[i + 1])) { buf += s[i + 1]; i += 2; continue }
    if ('`[h*_~='.includes(ch)) {
      for (const r of INLINE_RULES) {
        r.re.lastIndex = i
        const m = r.re.exec(s)
        // La fin du motif est lue AVANT make() : make() relance parseInline sur le contenu, qui réutilise
        // ces mêmes expressions (lastIndex remis à 0) ; relire lastIndex après faisait reculer i et bouclait
        // sans fin sur « **hello** » : l'onglet Notes se figeait (V0.17).
        const end = r.re.lastIndex
        if (m && end > i) {
          if (buf) { out.push({ t: 'text', v: buf }); buf = '' }
          out.push(r.make(m))
          i = end
          continue outer
        }
      }
    }
    buf += ch
    i++
  }
  if (buf) out.push({ t: 'text', v: buf })
  return out
}

/** Texte sans les marques de mise en forme : aperçus de liste, titres de secours. */
export function plainText(src: string): string {
  return src
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((l) => !TABLE_SEP.test(l) || !l.includes('-') || !l.includes('|'))
    .filter((l) => !/^\s*```/.test(l))
    .map((l) => {
      let t = l.trim()
      if (DIVIDER.test(t)) return ''
      t = t.replace(/^#{1,3}\s+/, '').replace(/^[▸▾▶▼]\s*/, '').replace(/^>\s?/, '')
      t = t.replace(/^(?:[-*•]|\d+[.)])\s+(?:\[( |x|X)\]\s*)?/, (_m, c) => (c === undefined ? '• ' : c === ' ' ? '☐ ' : '☑ '))
      if (TABLE_ROW.test(t)) t = splitRow(t).join(' · ')
      return inlinePlain(parseInline(t))
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function inlinePlain(xs: Inline[]): string {
  return xs.map((x) => (x.t === 'text' || x.t === 'code' ? x.v : inlinePlain(x.c))).join('')
}

/** Comme `inlinePlain`, mais rien ne se perd : l'adresse complète d'un lien reste, à côté de son texte. */
function inlineCopy(xs: Inline[]): string {
  return xs.map((x) => {
    if (x.t === 'text' || x.t === 'code') return x.v
    const inner = inlineCopy(x.c)
    if (x.t !== 'link') return inner
    return inner === shortUrl(x.href) || inner === x.href ? x.href : `${inner} (${x.href})`
  }).join('')
}

/**
 * V0.75 : le texte d'une note à coller ailleurs (WhatsApp, e-mail) : aucune marque de mise en forme,
 * mais les retours à la ligne, les listes, leurs retraits et les liens entiers sont gardés.
 */
export function copyText(src: string): string {
  const out: string[] = []
  const walk = (blocks: Block[], pad: string) => {
    for (const b of blocks) {
      switch (b.type) {
        case 'heading': out.push(pad + inlineCopy(parseInline(b.text))); break
        case 'paragraph': case 'quote': for (const l of b.lines) out.push(pad + inlineCopy(parseInline(l.trim()))); break
        case 'item': out.push(`${pad}${'  '.repeat(b.indent)}${b.kind === 'check' ? (b.checked ? '☑ ' : '☐ ') : b.kind === 'number' ? `${b.num ?? 1}. ` : '• '}${inlineCopy(parseInline(b.text))}`); break
        case 'code': out.push(...b.text.split('\n').map((l) => pad + l)); break
        case 'table': for (const r of [b.head, ...b.rows]) out.push(pad + r.map((c) => inlineCopy(parseInline(c))).join(' · ')); break
        case 'toggle': out.push(pad + inlineCopy(parseInline(b.title))); walk(b.children, `${pad}  `); break
        default: out.push('')
      }
    }
  }
  walk(parseBlocks(src), '')
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** Première ligne lisible : titre de secours d'une note sans titre. */
export function firstLine(src: string): string {
  return plainText(src).split('\n').find((l) => l.trim()) ?? ''
}

/** Coche / décoche la case de la ligne n (le reste du texte ne bouge pas). */
export function toggleCheckAt(src: string, line: number): string {
  const lines = src.split('\n')
  const l = lines[line]
  if (l === undefined) return src
  lines[line] = l.replace(/\[( |x|X)\]/, (_m, c) => (c === ' ' ? '[x]' : '[ ]'))
  return lines.join('\n')
}
