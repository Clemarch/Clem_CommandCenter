import { Fragment, useState, type ReactNode } from 'react'
import { parseBlocks, parseInline, type Block, type Inline } from '../lib/markdown'

/**
 * Affiche une note mise en forme (markdown simple, voir lib/markdown).
 * onCheck(ligne) : une case a été touchée ; onEdit(ligne) : toucher le texte ouvre l'édition.
 */
export function RichText({ text, onCheck, onEdit }: { text: string; onCheck?: (line: number) => void; onEdit?: (line: number) => void }) {
  return <div className="rich">{renderBlocks(parseBlocks(text), { onCheck, onEdit })}</div>
}

interface Ctx { onCheck?: (line: number) => void; onEdit?: (line: number) => void }

function renderBlocks(blocks: Block[], ctx: Ctx): ReactNode {
  // les lignes vides en tête / fin ne comptent pas ; plusieurs lignes vides = un seul espace
  const xs = blocks.filter((b, i) => b.type !== 'blank' || (i > 0 && blocks[i - 1].type !== 'blank'))
  return xs.map((b) => <BlockView key={b.line} b={b} ctx={ctx} />)
}

function BlockView({ b, ctx }: { b: Block; ctx: Ctx }) {
  const edit = ctx.onEdit ? () => ctx.onEdit!(b.line) : undefined
  switch (b.type) {
    case 'blank':
      return <div className="h-3" onClick={edit} />
    case 'heading': {
      const cls = b.level === 1 ? 'mt-5 mb-1 text-[26px] font-bold tracking-tight leading-tight' : b.level === 2 ? 'mt-4 mb-1 text-[21px] font-bold tracking-tight leading-snug' : 'mt-3 mb-0.5 text-[18px] font-semibold leading-snug'
      const Tag = (`h${b.level}`) as 'h1' | 'h2' | 'h3'
      return <Tag className={`${cls} first:mt-0`} onClick={edit}><InlineView xs={parseInline(b.text)} /></Tag>
    }
    case 'paragraph':
      return (
        <p className="my-0.5 whitespace-pre-wrap" onClick={edit}>
          {b.lines.map((l, i) => <Fragment key={i}>{i > 0 && '\n'}<InlineView xs={parseInline(l)} /></Fragment>)}
        </p>
      )
    case 'item':
      return (
        <div className="flex items-start gap-2 py-[3px]" style={{ paddingLeft: b.indent * 22 }}>
          {b.kind === 'check' ? (
            <button
              type="button"
              aria-label={b.checked ? 'Décocher' : 'Cocher'}
              onClick={() => ctx.onCheck?.(b.line)}
              className={`mt-[3px] flex h-[19px] w-[19px] shrink-0 items-center justify-center rounded-[6px] border-[1.5px] ${b.checked ? 'border-accent bg-accent text-accent-ink' : 'border-ink-3'}`}
            >
              {b.checked && <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 6.2l2.3 2.3 4.7-5" /></svg>}
            </button>
          ) : b.kind === 'number' ? (
            <span className="num min-w-[19px] shrink-0 text-right text-ink-2">{b.num}.</span>
          ) : (
            <span className="flex w-[19px] shrink-0 justify-center text-ink-2">{b.indent % 2 ? '◦' : '•'}</span>
          )}
          <span className={`min-w-0 flex-1 ${b.checked ? 'text-ink-3 line-through' : ''}`} onClick={edit}><InlineView xs={parseInline(b.text)} /></span>
        </div>
      )
    case 'quote':
      return b.callout ? (
        <div className="my-1.5 flex gap-2.5 rounded-[14px] bg-bg-3 px-3 py-2.5" onClick={edit}>
          <span className="shrink-0">{b.callout}</span>
          <div className="min-w-0 flex-1 whitespace-pre-wrap">{b.lines.map((l, i) => <Fragment key={i}>{i > 0 && '\n'}<InlineView xs={parseInline(l)} /></Fragment>)}</div>
        </div>
      ) : (
        <blockquote className="my-1.5 whitespace-pre-wrap border-l-[3px] border-ink-1 pl-3" onClick={edit}>
          {b.lines.map((l, i) => <Fragment key={i}>{i > 0 && '\n'}<InlineView xs={parseInline(l)} /></Fragment>)}
        </blockquote>
      )
    case 'divider':
      return <hr className="my-3 border-0 border-t border-line" onClick={edit} />
    case 'code':
      return <pre className="my-1.5 overflow-x-auto rounded-[12px] bg-bg-3 px-3 py-2.5 font-mono text-[13.5px] leading-snug" onClick={edit}>{b.text}</pre>
    case 'table':
      return (
        <div className="my-2 overflow-x-auto rounded-[12px] border border-line" onClick={edit}>
          <table className="w-full border-collapse text-[14.5px]">
            <thead>
              <tr className="bg-bg-3">{b.head.map((c, i) => <th key={i} className="border-line px-2.5 py-1.5 text-left font-semibold [&:not(:first-child)]:border-l" style={{ textAlign: b.align[i] }}><InlineView xs={parseInline(c)} /></th>)}</tr>
            </thead>
            <tbody>
              {b.rows.map((r, ri) => (
                <tr key={ri} className="border-t border-line">
                  {b.head.map((_, i) => <td key={i} className="border-line px-2.5 py-1.5 align-top [&:not(:first-child)]:border-l" style={{ textAlign: b.align[i] }}><InlineView xs={parseInline(r[i] ?? '')} /></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'toggle':
      return <Toggle b={b} ctx={ctx} />
  }
}

function Toggle({ b, ctx }: { b: Extract<Block, { type: 'toggle' }>; ctx: Ctx }) {
  const [open, setOpen] = useState(b.open)
  return (
    <div className="my-0.5">
      <button type="button" className="flex w-full items-start gap-1.5 py-[3px] text-left" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <svg className={`mt-[5px] shrink-0 text-ink-2 transition-transform ${open ? 'rotate-90' : ''}`} width="14" height="14" viewBox="0 0 14 14" fill="currentColor"><path d="M5 3l5 4-5 4z" /></svg>
        <span className="min-w-0 flex-1 font-medium">{b.title ? <InlineView xs={parseInline(b.title)} /> : <span className="text-ink-3">Bloc repliable</span>}</span>
      </button>
      {open && <div className="pl-5">{b.children.length ? renderBlocks(b.children, ctx) : <p className="text-ink-3" onClick={ctx.onEdit ? () => ctx.onEdit!(b.line) : undefined}>Vide. Indente des lignes sous le titre pour les y ranger.</p>}</div>}
    </div>
  )
}

function InlineView({ xs }: { xs: Inline[] }): ReactNode {
  return xs.map((x, i) => {
    switch (x.t) {
      case 'text': return <Fragment key={i}>{x.v}</Fragment>
      case 'b': return <strong key={i} className="font-semibold"><InlineView xs={x.c} /></strong>
      case 'i': return <em key={i}><InlineView xs={x.c} /></em>
      case 's': return <s key={i} className="text-ink-3"><InlineView xs={x.c} /></s>
      case 'mark': return <mark key={i} className="rounded-[4px] bg-[color-mix(in_srgb,var(--c-imp)_28%,transparent)] px-0.5 text-inherit"><InlineView xs={x.c} /></mark>
      case 'code': return <code key={i} className="rounded-[5px] bg-bg-3 px-1 py-px font-mono text-[0.88em] text-[#eb5757]">{x.v}</code>
      case 'link': return <a key={i} href={x.href} target="_blank" rel="noreferrer" className="text-accent underline decoration-accent/40 underline-offset-2" onClick={(e) => e.stopPropagation()}><InlineView xs={x.c} /></a>
    }
  })
}
