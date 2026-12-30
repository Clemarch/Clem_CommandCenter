import { useState } from 'react'
import type { Project } from '../db/types'
import { createProject } from '../domain/actions'

export interface ProjectOption { id: string; name: string; emoji?: string }

/**
 * V0.60 : ranger dans un projet sans se tromper. Les projets possibles en boutons (le plus probable d'abord),
 * « Autre… » pour choisir dans tous les projets, « ＋ Nouveau » pour en créer un sur place.
 * Jamais une seule proposition imposée : si elle est fausse, l'autre choix est à un toucher.
 */
export function ProjectChoices({ choices, projects, suggestedName = '', open = false, onPick }: {
  choices: ProjectOption[]; projects: Project[]; suggestedName?: string; /** Tous les projets montrés d'emblée. */ open?: boolean; onPick: (id: string, name: string) => void
}) {
  const [mode, setMode] = useState<'chips' | 'all' | 'new'>(open ? 'all' : 'chips')
  const [name, setName] = useState(suggestedName)
  const label = (p: ProjectOption) => `${p.emoji ? `${p.emoji} ` : ''}${p.name}`
  const chip = 'tap shrink-0 rounded-full px-3 py-1.5 text-[13.5px] font-semibold active:opacity-70'
  const create = async () => {
    const n = name.trim()
    if (!n) return
    const same = projects.find((p) => p.name.toLowerCase() === n.toLowerCase())
    const nice = n[0].toUpperCase() + n.slice(1)
    onPick(same?.id ?? await createProject({ name: nice }), same?.name ?? nice)
  }
  if (mode === 'new') return (
    <form className="flex min-w-0 gap-2" onSubmit={(e) => { e.preventDefault(); void create() }}>
      <input autoFocus className="field min-w-0 flex-1" placeholder="Nom du nouveau projet" value={name} onChange={(e) => setName(e.target.value)} enterKeyHint="done" aria-label="Nom du nouveau projet" />
      <button type="submit" className="shrink-0 rounded-xl bg-accent px-3 text-[14px] font-semibold text-accent-ink">Créer</button>
      <button type="button" className="shrink-0 px-1 text-[14px] text-ink-3" onClick={() => setMode('chips')} aria-label="Annuler">✕</button>
    </form>
  )
  const others = projects.filter((p) => !p.deletedAt && p.status !== 'done' && !choices.some((c) => c.id === p.id))
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Choisir le projet">
      {choices.map((c, i) => (
        <button key={c.id} className={`${chip} ${i === 0 ? 'bg-accent text-accent-ink' : 'bg-accent/12 text-accent'}`} onClick={() => onPick(c.id, c.name)}>{label(c)}</button>
      ))}
      {mode === 'all'
        ? others.map((p) => <button key={p.id} className={`${chip} bg-bg-2 text-ink-1`} onClick={() => onPick(p.id, p.name)}>{label(p)}</button>)
        : others.length > 0 && <button className={`${chip} bg-bg-2 text-ink-2`} onClick={() => setMode('all')}>Autre…</button>}
      <button className={`${chip} bg-bg-2 text-ink-2`} onClick={() => setMode('new')}>＋ Nouveau projet</button>
    </div>
  )
}
