import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { amendProposal, lineCtx, partsOf, type Part, type ProposalRef, type Slot } from '../../domain/jarvis/editable'
import type { Command, Ctx } from '../../domain/jarvis/parse'
import { keywords, projectChoices } from '../../domain/projectGuess'
import { IMPORTANCE_LABELS, URGENCY_LABELS } from '../../domain/rules/matrix'
import { fromLocalInput, toLocalInput } from '../../lib/format'
import { ProjectChoices } from '../../ui/ProjectChoices'
import { Sheet } from '../../ui/Sheet'
import { useToast } from '../../ui/Toast'

const TITLES: Record<Slot['type'], string> = {
  text: 'Corriger le texte', project: 'Dans quel projet ?', list: 'Dans quelle liste ?', task: 'Quelle tâche ?', note: 'Quelle note ?', resolution: 'Quelle résolution ?',
  when: 'Quand ?', importance: 'Quelle importance ?', urgency: 'Quelle urgence ?',
}

/** V0.75 : les lignes d'une proposition, où chaque objet surligné se touche pour être changé sans refuser le reste. */
export default function EditableRows({ commands, at, lines, bare, row }: {
  commands: Command[]; at: ProposalRef; lines: string[]
  /** Sans l'annonce (« Tâche : ») : la fiche de l'Inbox la montre déjà en titre. */
  bare?: (i: number) => boolean
  row: (i: number, content: ReactNode, editable: boolean) => ReactNode
}) {
  const ctx = useLiveQuery(lineCtx, [], null)
  const toast = useToast()
  const [edit, setEdit] = useState<{ i: number; slot: Slot } | null>(null)
  const save = async (value: string | null) => {
    if (!edit) return
    setEdit(null)
    try { await amendProposal(at, edit.i, edit.slot.key, value) } catch { toast.show('La correction n’a pas pu être gardée : réessaie') }
  }
  return (
    <>
      {commands.map((c, i) => {
        let parts: Part[] = ctx ? partsOf(c, ctx, commands) : []
        const editable = parts.some((p) => typeof p !== 'string')
        if (bare?.(i) && typeof parts[0] === 'string' && / : $/.test(parts[0])) parts = parts.slice(1)
        return <Fragment key={i}>{row(i, editable ? parts.map((p, k) => (typeof p === 'string' ? p : <Chip key={k} slot={p} onOpen={() => setEdit({ i, slot: p })} />)) : lines[i], editable)}</Fragment>
      })}
      {edit && ctx && createPortal(
        <div onClick={(e) => e.stopPropagation()}>
          <Sheet open title={TITLES[edit.slot.type]} onClose={() => setEdit(null)}>
            <Editor slot={edit.slot} command={commands[edit.i]} line={lines[edit.i] ?? ''} ctx={ctx} onSave={(v) => void save(v)} />
          </Sheet>
        </div>, document.body)}
    </>
  )
}

/** L'objet, surligné. Un toucher l'ouvre, sans cocher ni décocher la ligne. */
function Chip({ slot, onOpen }: { slot: Slot; onOpen: () => void }) {
  return (
    <button type="button" onClick={(e) => { e.preventDefault(); e.stopPropagation(); onOpen() }}
      aria-label={slot.empty ? slot.label.replace('＋', 'Ajouter :') : `Changer « ${slot.label} »`}
      className={`my-[3px] rounded-md px-1.5 py-1 text-left align-middle leading-snug active:opacity-60 ${slot.empty ? 'border border-dashed border-line text-ink-3' : 'bg-accent/15 font-medium text-accent'}`}>
      {slot.label}
    </button>
  )
}

const chip = 'tap rounded-full px-3.5 py-1.5 text-[14px] font-semibold active:opacity-70'
const on = 'bg-accent text-accent-ink'
const off = 'bg-bg-2 text-ink-1'

function Editor({ slot, command, line, ctx, onSave }: { slot: Slot; command: Command; line: string; ctx: Ctx; onSave: (v: string | null) => void }) {
  switch (slot.type) {
    case 'project': return <ProjectEditor slot={slot} line={line} onSave={onSave} />
    case 'when': return <WhenEditor slot={slot} snooze={command.kind === 'snooze'} dayOnly={command.kind === 'event' && Boolean(command.allDay)} onSave={onSave} />
    case 'text': return <TextEditor slot={slot} onSave={onSave} />
    case 'importance': case 'urgency': {
      const labels = slot.type === 'importance' ? IMPORTANCE_LABELS : URGENCY_LABELS
      return <div className="flex flex-wrap gap-2 pb-2">{labels.map((l, i) => <button key={l} className={`${chip} ${String(i) === slot.value ? on : off}`} onClick={() => onSave(String(i))}>{l}</button>)}</div>
    }
    case 'list': return <Pick items={(ctx.lists ?? []).map((l) => ({ id: l.id, name: l.name }))} slot={slot} near="" onSave={onSave} />
    case 'task': return <Pick items={(ctx.tasks ?? []).map((t) => ({ id: t.id, name: t.title }))} slot={slot} near={slot.label} onSave={onSave} />
    case 'note': return <Pick items={(ctx.notes ?? []).map((n) => ({ id: n.id, name: n.title }))} slot={slot} near={slot.label} onSave={onSave} />
    case 'resolution': return <Pick items={(ctx.resolutions ?? []).map((r) => ({ id: r.id, name: r.name }))} slot={slot} near="" onSave={onSave} />
  }
}

function ProjectEditor({ slot, line, onSave }: { slot: Slot; line: string; onSave: (v: string | null) => void }) {
  const data = useLiveQuery(async () => {
    const [projects, tasks, notes, lists, listItems] = await Promise.all([
      db.projects.orderBy('order').filter((p) => !p.deletedAt && p.status !== 'done').toArray(), db.tasks.filter((t) => !t.deletedAt && !!t.projectId).toArray(),
      db.notes.filter((n) => !n.deletedAt && !!n.projectId).toArray(), db.lists.filter((l) => !l.deletedAt && !!l.projectId).toArray(), db.listItems.toArray(),
    ])
    return { projects, tasks, notes, lists, listItems }
  }, [], null)
  if (!data) return null
  // Le projet que Jarvis a choisi est celui qui ne va pas : ses voisins d'abord
  const choices = projectChoices(line.replace(slot.label, ' '), data).choices.map((g) => g.project).filter((p) => p.id !== slot.value)
  return (
    <div className="space-y-3 pb-2">
      {!slot.empty && <p className="px-1 text-[13.5px] text-ink-3">Pour l’instant : <b className="font-semibold text-ink-2">{slot.label}</b></p>}
      <ProjectChoices key={choices.length} open={choices.length === 0} choices={choices.map((p) => ({ id: p.id, name: p.name, emoji: p.emoji }))} projects={data.projects.filter((p) => p.id !== slot.value)} onPick={(id) => onSave(id)} />
      {slot.optional && !slot.empty && <button className="tap px-1 text-[14px] font-semibold text-accent" onClick={() => onSave(null)}>Sans projet</button>}
    </div>
  )
}

function TextEditor({ slot, onSave }: { slot: Slot; onSave: (v: string | null) => void }) {
  const [v, setV] = useState(slot.value ?? '')
  const number = slot.key === 'n'
  return (
    <form className="space-y-3 pb-2" onSubmit={(e) => { e.preventDefault(); if (v.trim()) onSave(v) }}>
      {number
        ? <input autoFocus className="field num" type="number" inputMode="numeric" min={1} max={20} value={v} onChange={(e) => setV(e.target.value)} aria-label="Nombre" />
        : <textarea autoFocus className="field min-h-[72px]" rows={2} value={v} onChange={(e) => setV(e.target.value.replace(/\n/g, ' '))} aria-label="Texte" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (v.trim()) onSave(v) } }} enterKeyHint="done" />}
      <button type="submit" disabled={!v.trim()} className="w-full rounded-xl bg-accent px-3 py-3 text-[15px] font-semibold text-accent-ink disabled:opacity-40">Garder</button>
    </form>
  )
}

/** Quelques moments courants, puis la date exacte. */
function WhenEditor({ slot, snooze, dayOnly, onSave }: { slot: Slot; snooze: boolean; dayOnly: boolean; onSave: (v: string | null) => void }) {
  const exact = slot.value && !Number.isNaN(Date.parse(slot.value)) && /^\d{4}-/.test(slot.value) ? slot.value : undefined
  const [v, setV] = useState(dayOnly ? toLocalInput(exact).slice(0, 10) : toLocalInput(exact))
  const at = (days: number, h: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d }
  const now = new Date()
  const monday = ((8 - now.getDay()) % 7) || 7
  const quick: Array<[string, string]> = [
    ...(snooze ? [['Dans 1 heure', '+1h']] as Array<[string, string]> : []),
    ...(now.getHours() < 18 && !dayOnly ? [['Ce soir', at(0, 19).toISOString()]] as Array<[string, string]> : []),
    ['Demain', snooze ? 'tomorrow' : at(1, 9).toISOString()],
    ['Dans 3 jours', at(3, 9).toISOString()],
    ['Lundi', at(monday, 9).toISOString()],
    ['Dans 2 semaines', at(14, 9).toISOString()],
  ]
  const iso = v ? (dayOnly ? new Date(`${v}T00:00`).toISOString() : fromLocalInput(v)) : undefined
  return (
    <div className="space-y-3 pb-2">
      <div className="flex flex-wrap gap-2">
        {quick.map(([l, x]) => <button key={l} className={`${chip} ${x === slot.value ? on : off}`} onClick={() => onSave(dayOnly ? new Date(new Date(x).setHours(0, 0, 0, 0)).toISOString() : x)}>{l}</button>)}
        {slot.optional && !slot.empty && <button className={`${chip} ${off}`} onClick={() => onSave(null)}>Sans date</button>}
      </div>
      <div className="flex gap-2">
        <input type={dayOnly ? 'date' : 'datetime-local'} className="field num min-w-0 flex-1" value={v} onChange={(e) => setV(e.target.value)} aria-label="Date exacte" />
        <button disabled={!iso} className="shrink-0 rounded-xl bg-accent px-4 text-[15px] font-semibold text-accent-ink disabled:opacity-40" onClick={() => iso && onSave(iso)}>Garder</button>
      </div>
    </div>
  )
}

const flat = (x: string) => x.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')

/** Un autre objet du même genre : les plus proches d'abord, puis ce que tu cherches. */
function Pick({ items, slot, near, onSave }: { items: Array<{ id: string; name: string }>; slot: Slot; near: string; onSave: (v: string | null) => void }) {
  const [q, setQ] = useState('')
  const [shown, setShown] = useState(items)
  useEffect(() => {
    const others = items.filter((x) => x.id !== slot.value)
    const words = q.trim() ? flat(q).split(/\s+/) : []
    const close = keywords(near)
    setShown(words.length
      ? others.filter((x) => words.every((w) => flat(x.name).includes(w)))
      : others.map((x) => ({ x, n: close.filter((w) => keywords(x.name).includes(w)).length })).sort((a, b) => b.n - a.n).map((s) => s.x))
  }, [q, items, near, slot.value])
  return (
    <div className="space-y-2 pb-2">
      {items.length > 6 && <input className="field" type="search" placeholder="Chercher…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Chercher" />}
      <ul className="max-h-[46dvh] overflow-y-auto">
        {shown.slice(0, 40).map((x) => (
          <li key={x.id}><button className="flex min-h-[46px] w-full items-center rounded-xl px-2 py-2 text-left text-[15px] leading-snug active:bg-bg-2 [overflow-wrap:anywhere]" onClick={() => onSave(x.id)}>{x.name}</button></li>
        ))}
        {!shown.length && <li className="px-2 py-3 text-[14px] text-ink-3">Rien ne correspond.</li>}
      </ul>
    </div>
  )
}
