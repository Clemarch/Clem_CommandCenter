/**
 * Onglet « Projets » (V0.53, revu en V0.54) : maintenant (une date approche), en cours (à faire, sans urgence), en réserve (rien à faire).
 * Les listes restent dans le même onglet, à un geste : le sélecteur garde le dernier côté ouvert.
 */
import { useState } from 'react'
import { useNow } from '../../app/lifecycle'
import { useNav } from '../../app/nav'
import { getPane, setPane, type Pane } from '../../app/pane'
import { createProject } from '../../domain/actions'
import { attention, headline, lookOf, nowLine, type Attention, type PageData, type Tier } from '../../domain/projectPage'
import type { ProjectLook } from '../../db/types'
import { Button, Empty } from '../../ui/primitives'
import { IconChevron, IconPlus } from '../../ui/icons'
import { ListsPane } from './ListsPane'
import { STATUS_LABEL } from './labels'
import { Cover, tint } from './scenes'
import { useAllProjects } from './useProjectData'

export function ProjectsView() {
  const [pane, show] = useState<Pane>(getPane)
  const [adding, setAdding] = useState(false)
  const pick = (p: Pane) => { setPane(p); show(p); setAdding(false) }
  return (
    <>
      <header className="safe-top px-5 pb-3">
        <div className="flex items-center justify-between pt-4">
          <h1 className="title-xl">{pane === 'projects' ? 'Projets' : 'Listes'}</h1>
          <button type="button" aria-label={pane === 'projects' ? 'Nouveau projet' : 'Nouvelle liste'} aria-expanded={adding} onClick={() => setAdding((v) => !v)} className="flex h-11 w-11 items-center justify-center rounded-full bg-accent text-accent-ink active:opacity-70"><IconPlus /></button>
        </div>
      </header>
      <div className="px-4">
        <div className="segmented mb-4" role="group" aria-label="Projets ou listes">
          <button type="button" aria-pressed={pane === 'projects'} onClick={() => pick('projects')} className="min-h-[40px]">Projets</button>
          <button type="button" aria-pressed={pane === 'lists'} onClick={() => pick('lists')} className="min-h-[40px]">Listes</button>
        </div>
        {pane === 'projects' ? <ProjectsPane adding={adding} onAdded={() => setAdding(false)} /> : <ListsPane adding={adding} onAdded={() => setAdding(false)} />}
      </div>
    </>
  )
}

interface Row extends Attention { d: PageData; look: ProjectLook }

function ProjectsPane({ adding, onAdded }: { adding: boolean; onAdded: () => void }) {
  const { push } = useNav()
  const now = useNow()
  const all = useAllProjects()
  const [name, setName] = useState('')
  const [rest, setRest] = useState(false)
  if (!all) return null
  const live = all.filter((d) => d.project.status !== 'paused' && d.project.status !== 'done').map((d): Row => ({ d, look: lookOf(d, now), ...attention(d, now) })).sort((a, b) => b.score - a.score)
  const of = (t: Tier) => live.filter((r) => r.tier === t)
  const [first, ...soon] = of('now')
  const going = of('going')
  const kept = of('kept')
  const quiet = all.filter((d) => d.project.status === 'paused' || d.project.status === 'done').map((d): Row => ({ d, look: lookOf(d, now), tier: 'kept', score: 0 }))
  const open = (r: Row) => push({ kind: 'project', id: r.d.project.id })
  return (
    <div className="space-y-6">
      {adding && (
        <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (!name.trim()) return; const id = await createProject({ name }); onAdded(); push({ kind: 'project', id }) }}>
          <input autoFocus className="field" placeholder="Ex. Voyage Finlande" value={name} onChange={(e) => setName(e.target.value)} />
          <Button variant="primary" type="submit">Créer</Button>
        </form>
      )}
      {all.length === 0 && !adding && <Empty>Un projet regroupe tâches, notes et listes autour d’un sujet : un voyage, un déménagement, une idée. Touche + pour créer le premier.</Empty>}
      {first && (
        <Group title="Maintenant" what="Une date approche, ou ça se passe en ce moment">
          <Featured r={first} now={now} onOpen={() => open(first)} />
          {soon.map((r) => <Small key={r.d.project.id} r={r} now={now} onOpen={() => open(r)} />)}
        </Group>
      )}
      {going.length > 0 && <Group title="En cours" what="Des choses à faire, rien d’urgent">{going.map((r) => <Small key={r.d.project.id} r={r} now={now} onOpen={() => open(r)} />)}</Group>}
      {kept.length > 0 && <Group title="En réserve" what="Rien à faire : des idées et des infos gardées">{kept.map((r) => <Small key={r.d.project.id} r={r} now={now} onOpen={() => open(r)} />)}</Group>}
      {quiet.length > 0 && (
        <section>
          <button type="button" aria-expanded={rest} onClick={() => setRest((v) => !v)} className="flex min-h-[48px] w-full items-center gap-2 border-t border-line px-1 text-left text-[15px] font-medium"><span className="flex-1">Terminés et en pause</span><span className="num text-ink-2">{quiet.length}</span><IconChevron width={16} height={16} className={`text-ink-3 transition-transform ${rest ? 'rotate-90' : ''}`} /></button>
          {rest && <div className="space-y-2.5">{quiet.map((r) => <Small key={r.d.project.id} r={r} now={now} onOpen={() => open(r)} state />)}</div>}
        </section>
      )}
    </div>
  )
}

/** Le sous-titre dit ce qui met un projet là : aucun classement à deviner. */
const Group = ({ title, what, children }: { title: string; what: string; children: React.ReactNode }) => (
  <section aria-label={title}><div className="mb-2.5 px-1"><h2 className="text-[19px] leading-tight font-bold tracking-tight">{title}</h2><p className="text-[14px] text-ink-2">{what}</p></div><div className="space-y-2.5">{children}</div></section>
)

const Why = ({ r }: { r: Row }) => (r.why ? <span className="pj num block wrap-anywhere text-[14px] font-semibold" style={tint(r.d.project, !!r.d.trip)}><span style={{ color: 'var(--pj)' }}>{r.why}</span></span> : null)

/** Le projet du moment, en grand. */
function Featured({ r, now, onOpen }: { r: Row; now: Date; onOpen: () => void }) {
  const line = nowLine(r.d, r.look, now)
  const sub = headline(r.d, r.look, now)
  return (
    <button type="button" onClick={onOpen} className="card block w-full overflow-hidden text-left active:opacity-80">
      <Cover p={r.d.project} trip={!!r.d.trip} className="h-[150px] w-full" />
      <span className="block p-4">
        <span className="block wrap-anywhere text-[22px] leading-tight font-bold tracking-tight">{r.d.project.name}</span>
        {r.why ? <Why r={r} /> : <span className="num block wrap-anywhere text-[14px] text-ink-2">{sub}</span>}
        <span className="mt-2.5 block wrap-anywhere text-[16px] leading-snug font-semibold">{r.about ?? line.title}</span>
        {!r.about && line.detail && line.detail !== sub && <span className="block wrap-anywhere text-[14px] leading-snug text-ink-2">{line.detail}</span>}
      </span>
    </button>
  )
}

function Small({ r, now, onOpen, state }: { r: Row; now: Date; onOpen: () => void; state?: boolean }) {
  const line = nowLine(r.d, r.look, now)
  return (
    <button type="button" onClick={onOpen} className="card flex w-full items-center gap-3 p-3 text-left active:opacity-80">
      <Cover p={r.d.project} trip={!!r.d.trip} square className="h-[72px] w-[72px] shrink-0 rounded-[14px]" />
      <span className="min-w-0 flex-1">
        <span className="block wrap-anywhere text-[17px] font-bold tracking-tight">{r.d.project.name}</span>
        <Why r={r} />
        <span className={`${r.why ? 'block wrap-anywhere' : 'block wrap-anywhere'} text-[14px] leading-snug text-ink-2`}>{state ? STATUS_LABEL[r.d.project.status] : r.about ?? [line.title, line.detail].filter(Boolean).join(' · ')}</span>
      </span>
      <IconChevron width={16} height={16} className="shrink-0 text-ink-3" />
    </button>
  )
}
