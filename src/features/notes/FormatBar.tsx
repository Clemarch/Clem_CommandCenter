import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import { applyFormat, type Edit, type FormatOp } from '../../lib/mdEdit'

/** Hauteur cachée par le clavier iOS (la barre se pose juste au-dessus). */
function useKeyboardInset(): number {
  const [inset, setInset] = useState(0)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const up = () => setInset(Math.max(0, window.innerHeight - vv.height - vv.offsetTop))
    up()
    vv.addEventListener('resize', up)
    vv.addEventListener('scroll', up)
    return () => { vv.removeEventListener('resize', up); vv.removeEventListener('scroll', up) }
  }, [])
  return inset
}

const B = ({ label, children, onClick, wide }: { label: string; children: ReactNode; onClick: () => void; wide?: boolean }) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    // garder le clavier ouvert : pas de perte de focus du texte
    onPointerDown={(e) => e.preventDefault()}
    onMouseDown={(e) => e.preventDefault()}
    onClick={onClick}
    className={`flex h-9 ${wide ? 'px-2.5' : 'w-9'} shrink-0 items-center justify-center rounded-[9px] text-[15px] text-ink-1 active:bg-bg-3`}
  >
    {children}
  </button>
)

const Sep = () => <span className="mx-0.5 h-5 w-px shrink-0 bg-line" />

/** Barre de mise en forme collée au-dessus du clavier (ou de la barre d'onglets sans clavier), visible pendant l'écriture. */
export function FormatBar({ target, onApply, onDone }: { target: RefObject<HTMLTextAreaElement | null>; onApply: (e: Edit) => void; onDone: () => void }) {
  const inset = useKeyboardInset()
  const run = (op: FormatOp) => {
    const ta = target.current
    if (!ta) return
    onApply(applyFormat(ta.value, ta.selectionStart, ta.selectionEnd, op))
  }
  return (
    <div className="glass fixed inset-x-0 z-40 border-x-0 border-b-0 !bg-bg-2" style={{ bottom: inset > 40 ? inset : 'calc(var(--nav-h) + var(--sab) + 16px)' }}>
      <div className="mx-auto flex max-w-[720px] items-center gap-0.5 overflow-x-auto px-1.5 py-1">
        <B label="Titre 1" onClick={() => run('h1')}><b className="text-[15px]">H1</b></B>
        <B label="Titre 2" onClick={() => run('h2')}><b className="text-[14px]">H2</b></B>
        <B label="Titre 3" onClick={() => run('h3')}><b className="text-[13px]">H3</b></B>
        <Sep />
        <B label="Gras" onClick={() => run('bold')}><b className="text-[17px]">B</b></B>
        <B label="Italique" onClick={() => run('italic')}><i className="font-serif text-[17px]">I</i></B>
        <B label="Barré" onClick={() => run('strike')}><s className="text-[16px]">S</s></B>
        <B label="Surligner" onClick={() => run('mark')}><span className="rounded-[4px] bg-[color-mix(in_srgb,var(--c-imp)_35%,transparent)] px-1 text-[14px] font-semibold">A</span></B>
        <B label="Code" onClick={() => run('code')}><span className="font-mono text-[13px]">{'</>'}</span></B>
        <Sep />
        <B label="Liste à puces" onClick={() => run('bullet')}><ListIcon /></B>
        <B label="Liste numérotée" onClick={() => run('number')}><span className="num text-[13px] font-semibold">1.</span></B>
        <B label="Case à cocher" onClick={() => run('check')}><span className="flex h-[16px] w-[16px] items-center justify-center rounded-[4px] border-[1.5px] border-ink-1 text-[10px]">✓</span></B>
        <B label="Bloc repliable" onClick={() => run('toggle')}><svg width="15" height="15" viewBox="0 0 14 14" fill="currentColor"><path d="M4.5 2.5l6 4.5-6 4.5z" /></svg></B>
        <B label="Citation" onClick={() => run('quote')}><span className="text-[22px] leading-none">❝</span></B>
        <B label="Tableau" onClick={() => run('table')}><TableIcon /></B>
        <B label="Séparateur" onClick={() => run('divider')}><span className="text-[15px] font-bold">—</span></B>
        <Sep />
        <B label="Désindenter" onClick={() => run('outdent')}><span className="text-[16px]">⇤</span></B>
        <B label="Indenter" onClick={() => run('indent')}><span className="text-[16px]">⇥</span></B>
        <Sep />
        <B label="Terminé" wide onClick={onDone}><span className="text-[15px] font-semibold text-accent">OK</span></B>
      </div>
    </div>
  )
}

const ListIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><circle cx="3.5" cy="5" r="1" fill="currentColor" /><circle cx="3.5" cy="9" r="1" fill="currentColor" /><circle cx="3.5" cy="13" r="1" fill="currentColor" /><path d="M7 5h8M7 9h8M7 13h8" /></svg>
)
const TableIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2.5" y="3" width="13" height="12" rx="2" /><path d="M2.5 7h13M2.5 11h13M7 3v12M11 3v12" /></svg>
)
