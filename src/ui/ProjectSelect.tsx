import { useState } from 'react'
import type { Project } from '../db/types'
import { createProject } from '../domain/actions'

const NEW = '__new__'

/**
 * Choix du projet, avec création à la volée (V0.21) : « ＋ Nouveau projet… » ouvre un champ juste là ;
 * le projet est créé et choisi d'un coup, sans quitter la page.
 */
export function ProjectSelect({ projects, value, onChange, className = 'field' }: {
  projects: Project[]; value?: string; onChange: (id: string | undefined) => void; className?: string
}) {
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const create = async () => {
    const n = name.trim()
    if (!n) { setAdding(false); return }
    const same = projects.find((p) => p.name.toLowerCase() === n.toLowerCase())
    const id = same?.id ?? await createProject({ name: n[0].toUpperCase() + n.slice(1) })
    onChange(id)
    setName('')
    setAdding(false)
  }
  if (adding) return (
    <form className="flex min-w-0 flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); void create() }}>
      <input autoFocus className="field min-w-0 flex-1" placeholder="Nom du nouveau projet" value={name} onChange={(e) => setName(e.target.value)} enterKeyHint="done" aria-label="Nom du nouveau projet" />
      <button type="submit" className="shrink-0 rounded-xl bg-accent px-3 text-[14px] font-semibold text-accent-ink">Créer</button>
      <button type="button" className="shrink-0 px-1 text-[14px] text-ink-3" onClick={() => setAdding(false)} aria-label="Annuler">✕</button>
    </form>
  )
  return (
    <select className={className} value={value ?? ''} onChange={(e) => { if (e.target.value === NEW) setAdding(true); else onChange(e.target.value || undefined) }}>
      <option value="">Aucun</option>
      {projects.map((p) => <option key={p.id} value={p.id}>{p.emoji ? `${p.emoji} ` : ''}{p.name}</option>)}
      <option value={NEW}>＋ Nouveau projet…</option>
    </select>
  )
}
