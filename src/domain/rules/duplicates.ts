/**
 * Doublons de tâches : même chose dite plusieurs fois (« Mettre mes lentilles », « Mette lentilles de vue, rappel 5 min après »).
 * Règle locale, sans IA : mêmes mots (fautes de frappe tolérées), même jour d'échéance (ou aucune).
 */
import { isSameDay } from 'date-fns'
import type { Task } from '../../db/types'
import { tokenize } from '../../lib/text'

/** Mots de réglage qui ne font pas partie du sujet de la tâche. */
const NOISE = /\b(?:rappel+e?s?|relances?|relancer|sonneries?|alarmes?|reveils?|minutes?|min|mn|apres|avant|tard|demain|matin|soir|aujourd'hui|\d+\s*h\s*\d*|\d+)\b/gi

export function subjectTokens(title: string): string[] {
  return [...new Set(tokenize(title.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(NOISE, ' ')))]
}

function lev1(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  let j = 0
  let diff = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue }
    if (++diff > 1) return false
    if (a.length > b.length) i++
    else if (b.length > a.length) j++
    else { i++; j++ }
  }
  return diff + (a.length - i) + (b.length - j) <= 1
}

/** Deux mots se valent : identiques, l'un préfixe de l'autre (4 lettres au moins), ou une faute de frappe. */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.min(a.length, b.length) < 4) return false
  return a.startsWith(b) || b.startsWith(a) || lev1(a, b)
}

export function similarTitles(a: string, b: string): boolean {
  const ta = subjectTokens(a)
  const tb = subjectTokens(b)
  if (!ta.length || !tb.length) return false
  const common = ta.filter((x) => tb.some((y) => sameWord(x, y))).length
  const small = Math.min(ta.length, tb.length)
  // Tous les mots de la plus courte se retrouvent dans l'autre, ou 3/4 des mots en commun
  return (small >= 2 && common >= small) || (small === 1 && ta.length === 1 && tb.length === 1 && common === 1) || common / Math.max(ta.length, tb.length) >= 0.75
}

const sameDue = (a: Task, b: Task) => {
  const da = a.dueAt ?? a.hardDeadline
  const db = b.dueAt ?? b.hardDeadline
  if (!da || !db) return !da && !db
  return isSameDay(new Date(da), new Date(db))
}

export interface DuplicateGroup {
  /** La plus ancienne (la première formulation), enrichie des réglages des autres. */
  keep: Task
  drop: Task[]
  /** Ce que la tâche gardée reprend des doublons (relance, sonnerie, niveaux, projet, détails). */
  merged: Partial<Task>
}

export function mergeInto(keep: Task, drop: Task[]): Partial<Task> {
  const m: Partial<Task> = {}
  for (const d of drop) {
    if (!keep.followUpMin && d.followUpMin && !m.followUpMin) m.followUpMin = d.followUpMin
    if (!keep.alarm && d.alarm) m.alarm = true
    if (d.importance > Math.max(keep.importance, m.importance ?? 0)) { m.importance = d.importance; m.importanceSource = d.importanceSource }
    if (d.urgency > Math.max(keep.urgency, m.urgency ?? 0)) { m.urgency = d.urgency; m.urgencySource = d.urgencySource }
    if (!keep.projectId && d.projectId && !m.projectId) m.projectId = d.projectId
    if (!keep.hardDeadline && d.hardDeadline && !m.hardDeadline) m.hardDeadline = d.hardDeadline
    if (d.details && !(keep.details ?? '').includes(d.details)) m.details = [m.details ?? keep.details, d.details].filter(Boolean).join('\n')
    const tags = [...new Set([...keep.tags, ...(m.tags ?? []), ...d.tags])]
    if (tags.length > keep.tags.length) m.tags = tags
  }
  return m
}

/** Groupes de doublons parmi les tâches actives (pas les fils continus). */
export function findDuplicates(tasks: Task[]): DuplicateGroup[] {
  const live = tasks.filter((t) => !t.deletedAt && t.status === 'active' && t.kind === 'task')
  const used = new Set<string>()
  const groups: DuplicateGroup[] = []
  for (const t of live) {
    if (used.has(t.id)) continue
    const same = live.filter((o) => o.id !== t.id && !used.has(o.id) && sameDue(t, o) && similarTitles(t.title, o.title))
    if (!same.length) continue
    const all = [t, ...same].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    all.forEach((x) => used.add(x.id))
    groups.push({ keep: all[0], drop: all.slice(1), merged: mergeInto(all[0], all.slice(1)) })
  }
  return groups
}

/** Références (n° de colis, de commande, de dossier) : 6 caractères au moins avec un chiffre, 8 pour un nombre seul. */
export function refsIn(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.toUpperCase().matchAll(/\b[A-Z0-9][A-Z0-9-]{5,}\b/g)) {
    const r = m[0].replace(/-/g, '')
    if (!/\d/.test(r)) continue
    if (/^\d+$/.test(r) ? r.length < 8 : r.length < 6) continue
    if (/^20\d{6}$/.test(r)) continue // une date AAAAMMJJ
    out.add(r)
  }
  return [...out]
}

/**
 * V0.31 — fil par situation : la tâche encore ouverte qui parle de la même chose (même référence,
 * ou titre semblable créé il y a moins de 30 jours). Un colis « expédié » puis « en point relais »
 * met à jour la même tâche au lieu d'en créer une deuxième.
 */
export function findSituation(tasks: Task[], title: string, details = '', now = new Date()): Task | undefined {
  const open = tasks.filter((t) => !t.deletedAt && t.status !== 'done' && t.kind === 'task' && !t.recurrence)
  const refs = refsIn(`${title} ${details}`)
  if (refs.length) {
    const byRef = open.find((t) => refsIn(`${t.title} ${t.details ?? ''}`).some((r) => refs.includes(r)))
    if (byRef) return byRef
  }
  const recent = now.getTime() - 30 * 864e5
  return open.find((t) => new Date(t.createdAt).getTime() >= recent && similarTitles(t.title, title))
}
