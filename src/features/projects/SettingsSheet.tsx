/** Réglages d'un projet (V0.53), derrière « ··· » : nom, état, dates, contexte, couverture, présentation, éléments à rattacher. */
import { useState } from 'react'
import { format } from 'date-fns'
import type { Project } from '../../db/types'
import { updateProject } from '../../domain/actions'
import { fromLocalInput } from '../../lib/format'
import { Sheet } from '../../ui/Sheet'
import { IconChevron } from '../../ui/icons'
import { STATUS_LABEL } from './labels'
import type { AttachKind } from './AttachSheet'

const EMOJIS = ['🌴', '✈️', '🏠', '💼', '🎓', '💪', '🎨', '📸', '💰', '❤️', '🧰', '🌱']

export function SettingsSheet({ project, look, open, onClose, onLook, onCover, onAttach, onStages, onDelete }: {
  project: Project; look: string; open: boolean; onClose: () => void; onLook: () => void; onCover: () => void; onAttach: (k: AttachKind) => void; onStages: () => void; onDelete: () => void
}) {
  const [emoji, setEmoji] = useState(false)
  const save = (patch: Partial<Project>) => updateProject(project.id, patch)
  const date = (label: string, key: 'startDate' | 'targetDate') => (
    <label className="flex items-center justify-between gap-3"><span className="text-[15px]">{label}</span>
      <input type="date" className="field num !w-auto" value={project[key] ? format(new Date(project[key]!), 'yyyy-MM-dd') : ''} onChange={(e) => save({ [key]: e.target.value ? fromLocalInput(`${e.target.value}T09:00`) : undefined })} /></label>
  )
  const line = (label: string, value: string, run: () => void) => <button type="button" onClick={run} className="flex min-h-[48px] w-full items-center gap-2 border-b border-line text-left text-[15px] last:border-0 active:opacity-60"><span className="flex-1">{label}</span><span className="max-w-[55%] wrap-anywhere text-[14px] text-ink-2">{value}</span><IconChevron width={16} height={16} className="text-ink-3" /></button>
  return (
    <Sheet open={open} onClose={onClose} title="Réglages du projet">
      <div className="space-y-4 pb-2">
        <div className="flex gap-2">
          <button type="button" onClick={() => setEmoji((v) => !v)} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-bg-3 text-[24px]" aria-label="Changer l’icône">{project.emoji ?? '◆'}</button>
          <input key={project.id} className="field font-semibold" aria-label="Nom du projet" defaultValue={project.name} onBlur={(e) => { const n = e.target.value.trim(); if (n && n !== project.name) void save({ name: n }) }} />
        </div>
        {emoji && <div className="flex flex-wrap gap-1">{EMOJIS.map((e) => <button key={e} type="button" className="tap text-[24px]" onClick={() => { void save({ emoji: e }); setEmoji(false) }}>{e}</button>)}<button type="button" className="tap px-2 text-[14px] text-ink-2" onClick={() => { void save({ emoji: undefined }); setEmoji(false) }}>Aucune</button></div>}
        <div className="segmented">{(Object.keys(STATUS_LABEL) as Project['status'][]).map((s) => <button key={s} type="button" aria-pressed={project.status === s} onClick={() => save({ status: s })}>{STATUS_LABEL[s]}</button>)}</div>
        {date('Début', 'startDate')}
        {date('Fin', 'targetDate')}
        <textarea key={`d${project.id}`} className="field min-h-20" aria-label="Objectif et contexte" placeholder="Objectif, contexte…" defaultValue={project.description} onBlur={(e) => e.target.value !== project.description && save({ description: e.target.value })} />
        <div>
          {line('Toujours en premier', project.pinned ? 'Oui' : 'Non', () => void save({ pinned: !project.pinned }))}
          {line('Présentation', look, onLook)}
          {line('Couverture', project.coverAttachmentId ? 'Ta photo' : 'Dessinée', onCover)}
          {line('Étapes', project.stages?.length ? String(project.stages.length) : 'Aucune', onStages)}
          {line('Rattacher une tâche', '', () => onAttach('task'))}
          {line('Rattacher une note', '', () => onAttach('note'))}
          {line('Rattacher une liste', '', () => onAttach('list'))}
        </div>
        <button type="button" className="tap w-full text-[15px] text-[#ff3b30]" onClick={onDelete}>Supprimer le projet</button>
      </div>
    </Sheet>
  )
}
