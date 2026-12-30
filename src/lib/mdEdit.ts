/**
 * Actions de la barre de mise en forme : fonctions pures sur (texte, sélection) → (texte, sélection).
 */

export interface Edit { value: string; start: number; end: number }

export type LineOp = 'h1' | 'h2' | 'h3' | 'bullet' | 'number' | 'check' | 'quote' | 'toggle'
export type WrapOp = 'bold' | 'italic' | 'strike' | 'mark' | 'code'
export type FormatOp = LineOp | WrapOp | 'table' | 'divider' | 'indent' | 'outdent'

const WRAP: Record<WrapOp, string> = { bold: '**', italic: '*', strike: '~~', mark: '==', code: '`' }
const PREFIX: Record<LineOp, string> = { h1: '# ', h2: '## ', h3: '### ', bullet: '- ', number: '1. ', check: '- [ ] ', quote: '> ', toggle: '▸ ' }
/** Toutes les marques de début de ligne qu'une autre remplace (un titre devient une puce, etc.). */
const ANY_PREFIX = /^(#{1,3}\s+|[-*•]\s+\[[ xX]\]\s*|[-*•]\s+|\d+[.)]\s+|>\s?|[▸▾▶▼]\s*)/

export function applyFormat(value: string, start: number, end: number, op: FormatOp): Edit {
  if (op in WRAP) return wrap(value, start, end, WRAP[op as WrapOp])
  if (op in PREFIX) return linePrefix(value, start, end, op as LineOp)
  if (op === 'indent' || op === 'outdent') return indent(value, start, end, op === 'indent')
  if (op === 'divider') return insertBlock(value, start, end, '---', 3)
  // tableau 3 × 2, curseur dans la première cellule
  const tpl = '| Colonne | Colonne | Colonne |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |'
  return insertBlock(value, start, end, tpl, 2, 9)
}

function lineBounds(value: string, start: number, end: number): [number, number] {
  const a = value.lastIndexOf('\n', start - 1) + 1
  let b = value.indexOf('\n', end > start && value[end - 1] === '\n' ? end - 1 : end)
  if (b < 0) b = value.length
  return [a, b]
}

function wrap(value: string, start: number, end: number, m: string): Edit {
  const sel = value.slice(start, end)
  // déjà entouré → on retire
  if (value.slice(start - m.length, start) === m && value.slice(end, end + m.length) === m && sel) {
    return { value: value.slice(0, start - m.length) + sel + value.slice(end + m.length), start: start - m.length, end: end - m.length }
  }
  if (sel.length > 2 * m.length && sel.startsWith(m) && sel.endsWith(m)) {
    const inner = sel.slice(m.length, -m.length)
    return { value: value.slice(0, start) + inner + value.slice(end), start, end: start + inner.length }
  }
  // garder les espaces hors des marques (« **mot** » et pas « **mot **»)
  const lead = sel.match(/^\s*/)![0].length
  const trail = sel.match(/\s*$/)![0].length
  const s = start + lead
  const e = Math.max(s, end - trail)
  const inner = value.slice(s, e)
  return { value: value.slice(0, s) + m + inner + m + value.slice(e), start: s + m.length, end: e + m.length }
}

function linePrefix(value: string, start: number, end: number, op: LineOp): Edit {
  const [a, b] = lineBounds(value, start, end)
  const lines = value.slice(a, b).split('\n')
  const p = PREFIX[op]
  const has = (l: string) => {
    const t = l.trimStart()
    if (op === 'number') return /^\d+[.)]\s+/.test(t)
    if (op === 'bullet') return /^[-*•]\s+/.test(t) && !/^[-*•]\s+\[[ xX]\]/.test(t)
    if (op === 'check') return /^[-*•]\s+\[[ xX]\]/.test(t)
    if (op === 'toggle') return /^[▸▾▶▼]/.test(t)
    if (op === 'quote') return t.startsWith('>')
    return t.startsWith(p)
  }
  const nonEmpty = lines.filter((l) => l.trim())
  const removing = nonEmpty.length > 0 && nonEmpty.every(has)
  let n = 0
  const out = lines.map((l) => {
    if (!l.trim() && lines.length > 1) return l
    const ind = l.match(/^\s*/)![0]
    const rest = l.slice(ind.length).replace(ANY_PREFIX, '')
    if (removing) return ind + rest
    n++
    const pre = op === 'number' ? `${n}. ` : p
    // titres et blocs repliables : toujours en début de ligne
    return (op.startsWith('h') || op === 'toggle' ? '' : ind) + pre + rest
  })
  const text = out.join('\n')
  const v = value.slice(0, a) + text + value.slice(b)
  // une seule ligne : le curseur garde sa place dans le texte
  if (lines.length === 1) {
    const delta = text.length - lines[0].length
    const pos = Math.max(a + (text.length - text.replace(ANY_PREFIX, '').length), Math.min(a + text.length, end + delta))
    return { value: v, start: start === end ? pos : Math.max(a, start + delta), end: pos }
  }
  return { value: v, start: a, end: a + text.length }
}

function indent(value: string, start: number, end: number, more: boolean): Edit {
  const [a, b] = lineBounds(value, start, end)
  const lines = value.slice(a, b).split('\n')
  let d0 = 0
  let dAll = 0
  const out = lines.map((l, i) => {
    let r = l
    if (more) r = '  ' + l
    else if (l.startsWith('  ')) r = l.slice(2)
    else if (l.startsWith('\t') || l.startsWith(' ')) r = l.slice(1)
    if (i === 0) d0 = r.length - l.length
    dAll += r.length - l.length
    return r
  })
  const text = out.join('\n')
  return { value: value.slice(0, a) + text + value.slice(b), start: Math.max(a, start + d0), end: Math.max(a, end + dAll) }
}

function insertBlock(value: string, start: number, end: number, block: string, caret: number, caretEnd?: number): Edit {
  const before = value.slice(0, start)
  const after = value.slice(end)
  const pre = before === '' || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
  const post = after.startsWith('\n') ? '' : '\n'
  const s = before.length + pre.length
  return { value: before + pre + block + post + after, start: s + caret, end: s + (caretEnd ?? caret) }
}

/**
 * Entrée dans une liste : continue la puce / la case / le numéro (et l'indentation d'un bloc repliable).
 * Ligne de liste vide → on sort de la liste. Retourne null si Entrée doit rester normale.
 */
export function continueList(value: string, pos: number): Edit | null {
  const a = value.lastIndexOf('\n', pos - 1) + 1
  const line = value.slice(a, pos)
  const m = line.match(/^(\s*)([-*•]\s+\[[ xX]\]\s*|[-*•]\s+|(\d+)([.)])\s+)(.*)$/)
  if (m) {
    const [, ind, marker, num, sep, rest] = m
    if (!rest.trim()) {
      // ligne vide : on retire la puce (ou on remonte d'un niveau)
      const back = ind.length >= 2 ? ind.slice(2) + marker : ''
      const v = value.slice(0, a) + back + value.slice(pos)
      return { value: v, start: a + back.length, end: a + back.length }
    }
    const next = num ? `${Number(num) + 1}${sep} ` : /\[[ xX]\]/.test(marker) ? marker.replace(/\[[xX]\]/, '[ ]') : marker
    const ins = `\n${ind}${next}`
    return { value: value.slice(0, pos) + ins + value.slice(pos), start: pos + ins.length, end: pos + ins.length }
  }
  // titre d'un bloc repliable → la ligne suivante est dans le bloc
  if (/^[▸▾▶▼]/.test(line)) {
    const ins = '\n  '
    return { value: value.slice(0, pos) + ins + value.slice(pos), start: pos + ins.length, end: pos + ins.length }
  }
  // dans un bloc (ligne indentée) : garder l'indentation ; ligne indentée vide → sortir
  const ind = line.match(/^\s+/)?.[0]
  if (ind) {
    if (!line.trim()) {
      const back = ind.slice(2)
      return { value: value.slice(0, a) + back + value.slice(pos), start: a + back.length, end: a + back.length }
    }
    const ins = `\n${ind}`
    return { value: value.slice(0, pos) + ins + value.slice(pos), start: pos + ins.length, end: pos + ins.length }
  }
  return null
}
