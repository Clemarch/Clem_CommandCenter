/**
 * Choisir la présentation (V0.53) : chaque présentation est montrée avec les vraies données du projet avant d'être choisie.
 * En dessous, les blocs à épingler en haut ou à masquer.
 */
import { useRef, useState } from 'react'
import type { ProjectBlock, ProjectLook } from '../../db/types'
import { updateProject } from '../../domain/actions'
import { autoLook, BLOCK_NAME, blocksOf, hasBlock, LOOKS, lookName, type PageData } from '../../domain/projectPage'
import { Sheet } from '../../ui/Sheet'
import { useToast } from '../../ui/Toast'
import { BlockView } from './Blocks'
import { Hero } from './Heroes'
import { ProjectHeader } from './ProjectHeader'
import { Btn, type PageActions } from './parts'
import { tint } from './scenes'

const nope = () => {}
const INERT: PageActions = { push: nope, complete: nope, open: nope, snooze: nope, place: nope, settled: nope, nudge: nope, focus: nope, readPdf: nope, settings: nope, writeHere: nope, jarvis: nope, start: nope }
const W = 390, SCALE = 0.62, H = 640

export function LookSheet({ d, now, shown, open, onClose }: { d: PageData; now: Date; /** Présentation affichée en ce moment. */ shown: ProjectLook; open: boolean; onClose: () => void }) {
  const toast = useToast()
  const auto = autoLook(d, now)
  // La présentation affichée d'abord, puis celle de l'automatique, puis les autres
  const [order] = useState(() => [...new Set<ProjectLook>([shown, auto.look, ...LOOKS.map((l) => l.id)])])
  const [at, setAt] = useState(0)
  const rail = useRef<HTMLDivElement>(null)
  const seen = order[at] ?? shown
  const before = { look: d.project.look }
  const pick = async (look: ProjectLook | undefined) => {
    await updateProject(d.project.id, { look })
    onClose()
    toast.show(look ? `Présentation : ${lookName(look)}` : `Choix automatique : ${lookName(auto.look)}`, { undo: () => updateProject(d.project.id, before) })
  }
  const go = (i: number) => rail.current?.children[i]?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', inline: 'center', block: 'nearest' })
  const pinned = d.project.pinnedBlocks ?? []
  const hidden = d.project.hiddenBlocks ?? []
  const flip = (list: ProjectBlock[], b: ProjectBlock) => (list.includes(b) ? list.filter((x) => x !== b) : [...list, b])
  const present = (Object.keys(BLOCK_NAME) as ProjectBlock[]).filter((b) => hasBlock(b, d, shown, now) || hidden.includes(b) || pinned.includes(b))
  const chosen = d.project.look

  return (
    <Sheet open={open} onClose={onClose} title="Présentation du projet">
      <p className="pj-sub -mt-1 px-1 pb-3 text-[14px]">{chosen ? `Tu as choisi « ${lookName(chosen)} ».` : `Choix automatique : « ${lookName(auto.look)} », parce que ${auto.why}.`} Fais glisser pour voir les autres avec ton projet dedans.</p>
      <div ref={rail} className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-[calc(50%-105px)] pb-2" onScroll={(e) => { const el = e.currentTarget; setAt(Math.max(0, Math.min(order.length - 1, Math.round(el.scrollLeft / (W * SCALE + 12))))) }}>
        {order.map((l, i) => (
          <div key={l} className="shrink-0 snap-center" style={{ width: W * SCALE }}>
            <div className="relative overflow-hidden rounded-[22px] border" style={{ height: H * SCALE, borderColor: i === at ? 'var(--c-accent)' : 'var(--c-line)', background: 'var(--c-bg-0)' }}>
              {/* L'aperçu est la vraie page, réduite et sans gestes ; on ne dessine que les voisins */}
              {Math.abs(i - at) <= 1 && (
                <div inert aria-hidden="true" className="pj absolute top-0 left-0 origin-top-left" style={{ width: W, transform: `scale(${SCALE})`, ...tint(d.project, !!d.trip) }}>
                  <ProjectHeader d={d} look={l} now={now} preview />
                  <div className="relative -mt-5 space-y-6 px-4 pb-6"><Hero look={l} d={d} now={now} act={INERT} />{blocksOf(d, l, now).slice(0, 3).map((b) => <BlockView key={b} b={b} look={l} d={d} now={now} act={INERT} />)}</div>
                </div>
              )}
              <button type="button" className="absolute inset-0" aria-label={`Aperçu : ${lookName(l)}`} onClick={() => go(i)} />
            </div>
          </div>
        ))}
      </div>
      <div className="text-center" aria-live="polite">
        <p className="text-[17px] font-semibold">{lookName(seen)}{seen === auto.look ? <span className="ml-2 rounded-full bg-bg-3 px-2 py-0.5 align-[2px] text-[12px] font-medium">conseillée</span> : null}</p>
        <p className="pj-sub mx-auto max-w-[300px] text-[14px]">{LOOKS.find((l) => l.id === seen)!.what}</p>
      </div>
      <div className="pj mt-3 flex gap-2" style={tint(d.project, !!d.trip)}>
        {chosen === seen ? <Btn kind="soft" disabled>Déjà choisie</Btn> : <Btn onClick={() => void pick(seen)}>Choisir celle-ci</Btn>}
        {chosen && <Btn kind="soft" onClick={() => void pick(undefined)}>Revenir à l’automatique</Btn>}
      </div>
      {present.length > 0 && (
        <>
          <h3 className="mt-6 mb-1 px-1 text-[17px] font-semibold">Blocs de la page</h3>
          <ul className="pb-2">
            {present.map((b) => (
              <li key={b} className="flex min-h-[48px] items-center gap-2 border-b border-line last:border-0">
                <span className={`flex-1 px-1 text-[15px] ${hidden.includes(b) ? 'text-ink-3' : ''}`}>{BLOCK_NAME[b]}</span>
                <Chip on={pinned.includes(b)} label={pinned.includes(b) ? 'En haut' : 'Épingler'} name={BLOCK_NAME[b]} onClick={() => updateProject(d.project.id, { pinnedBlocks: flip(pinned, b), hiddenBlocks: hidden.filter((x) => x !== b) })} />
                <Chip on={hidden.includes(b)} label={hidden.includes(b) ? 'Masqué' : 'Masquer'} name={BLOCK_NAME[b]} onClick={() => updateProject(d.project.id, { hiddenBlocks: flip(hidden, b), pinnedBlocks: pinned.filter((x) => x !== b) })} />
              </li>
            ))}
          </ul>
        </>
      )}
    </Sheet>
  )
}

const Chip = ({ on, label, name, onClick }: { on: boolean; label: string; name: string; onClick: () => void }) => (
  <button type="button" aria-pressed={on} aria-label={`${label} : ${name}`} onClick={onClick} className={`min-h-[36px] rounded-full px-3 text-[13.5px] font-medium ${on ? 'bg-accent text-accent-ink' : 'bg-bg-3'}`}>{label}</button>
)
