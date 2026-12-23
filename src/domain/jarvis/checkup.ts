/**
 * Contrôle des données par Jarvis (V0.21) : une fois par jour (ou à la demande),
 * Jarvis passe les contrôles de `rules/checkups`, note le résultat dans sa conversation
 * et propose de corriger. En autonomie « Autonome », il corrige tout seul (avec Annuler).
 */
import { currentDb, getMeta, setMeta, tidyTasks } from '../actions'
import { nowIso, uid } from '../../lib/ids'
import type { CalEvent } from '../rules/dashboard'
import type { CalDraft } from '../calendar'
import { draftsAsEvents, taskEventIds } from '../calendar'
import { aiFixableTaskIds, checkData, checkSummary, healthScore, nextCheckDue, type Finding } from '../rules/checkups'
import { addJournal } from './journal'
import type { Target } from './focused'

export interface DataCheck { at: string; findings: Finding[]; score: number; total: number }

export const CHECK_FIX = 'Corriger avec l’IA'
export const CHECK_SEE = 'Voir le détail'

export async function loadCheckInput() {
  const db = currentDb()
  const [tasks, notes, projects, inbox, sessions, resolutions, entries, meta] = await Promise.all([
    db.tasks.toArray(), db.notes.toArray(), db.projects.toArray(), db.inbox.toArray(),
    db.threadSessions.toArray(), db.resolutions.toArray(), db.resolutionEntries.toArray(),
    db.meta.bulkGet(['calendar', 'calOut']),
  ])
  const cal = meta[0]?.value as { events?: CalEvent[] } | undefined
  const drafts = (meta[1]?.value as CalDraft[] | undefined) ?? []
  const mine = taskEventIds(drafts)
  const events = [...(cal?.events ?? []).filter((e) => !mine.has(e.id)), ...draftsAsEvents(drafts)]
  return { tasks, notes, projects, inbox, sessions, resolutions, entries, events }
}

/** Passe les contrôles et garde le résultat (meta `dataCheck`). */
export async function computeDataCheck(now: Date = new Date()): Promise<DataCheck> {
  const input = await loadCheckInput()
  // V0.56 : un titre venu d'un carnet garde ses mots, même long
  const fromDoc = await import('../tripTitles').then((m) => m.tripTaskIds())
  const findings = checkData(input, now).flatMap((f) => {
    if (f.id !== 'longTitle') return [f]
    const items = f.items.filter((it) => !fromDoc.has(it.id))
    return items.length ? [{ ...f, items, title: items.length === f.items.length ? f.title : `${items.length} titre${items.length > 1 ? 's' : ''} trop long${items.length > 1 ? 's' : ''}` }] : []
  })
  // Deep work (V0.22) : rendez-vous qui empiètent sur les plages protégées
  const D = await import('./deepwork')
  const inv = D.deepInvasions(await D.getDeepWork(), input.events, now)
  // Notes (V0.22) : contradictions et infos périmées (contrôle IA hebdomadaire), dates passées dans des notes de projets actifs
  const N = await import('./notesAi')
  const coh = await getMeta<{ at: string; issues: Array<{ kind: string; why: string; a: { noteId: string; title: string; text: string }; b?: { noteId: string; title: string; text: string } }> }>('coherence')
  const live = new Set(input.notes.filter((n) => !n.deletedAt).map((n) => n.id))
  const issues = (coh?.issues ?? []).filter((x) => live.has(x.a.noteId) && (!x.b || live.has(x.b.noteId)))
  for (const kind of ['contradiction', 'perime'] as const) {
    const list = issues.filter((x) => x.kind === kind)
    if (!list.length) continue
    findings.push({
      id: kind === 'contradiction' ? 'contradiction' : 'outdatedNote', level: kind === 'contradiction' ? 'fix' : 'warn', fix: 'manual',
      title: kind === 'contradiction' ? `${list.length} contradiction${list.length > 1 ? 's' : ''} entre tes notes` : `${list.length} info${list.length > 1 ? 's' : ''} périmée${list.length > 1 ? 's' : ''} dans tes notes`,
      detail: list.slice(0, 2).map((x) => x.why || x.a.text).join(' · '),
      items: list.flatMap((x) => [{ type: 'note' as const, id: x.a.noteId, label: x.a.title || 'Sans titre' }, ...(x.b ? [{ type: 'note' as const, id: x.b.noteId, label: x.b.title || 'Sans titre' }] : [])]).filter((it, i, all) => all.findIndex((y) => y.id === it.id) === i),
    })
  }
  const activeP = new Set(input.projects.filter((p) => !p.deletedAt && p.status === 'active').map((p) => p.id))
  const dated = input.notes.filter((n) => !n.deletedAt && n.projectId && activeP.has(n.projectId) && N.pastDatesIn(n.body, now).length && now.getTime() - new Date(n.updatedAt).getTime() > 30 * 864e5)
  if (dated.length) findings.push({ id: 'outdatedNote', level: 'info', fix: 'manual', title: `${dated.length} note${dated.length > 1 ? 's' : ''} de projet actif avec des dates passées`, detail: 'Encore à jour ? Sinon, archive ou corrige.', items: dated.slice(0, 30).map((n) => ({ type: 'note' as const, id: n.id, label: n.title || 'Sans titre' })) })
  if (inv.length) findings.push({ id: 'deepInvaded', level: 'warn', fix: 'manual', title: `${inv.length} rendez-vous sur tes plages de deep work`, detail: 'À déplacer si possible, sinon Jarvis cale le travail de fond ailleurs.', items: [] })
  const total = input.tasks.filter((t) => !t.deletedAt && (t.status === 'active' || t.status === 'drift')).length
    + input.notes.filter((n) => !n.deletedAt).length + input.projects.filter((p) => !p.deletedAt).length
  const check: DataCheck = { at: now.toISOString(), findings, score: healthScore(findings, total), total }
  await setMeta('dataCheck', check)
  return check
}

const FIX_PROMPT: Record<string, string> = {
  taskNoProject: 'range chaque tâche sans projet dans le projet qui lui correspond, et regroupe sous un même projet les tâches et notes d’un même sujet (crée le projet s’il manque vraiment)',
  noteNoProject: 'rattache une note sans projet seulement au projet dont elle parle vraiment ("noteEdit" avec "project"), sinon laisse-la ; ne relie pas les notes entre elles ni aux tâches',
  taskNoLevels: 'donne à chaque tâche une importance et une urgence réalistes et sobres : urgence 3 seulement si sa date tombe dans les 2 jours, 2 dans la semaine, sinon 0 ou 1 ; importance 3 rare (santé, argent, démarche qui bloque), dans le doute 1',
  instructionTitle: 'réécris les titres qui contiennent une consigne pour ne garder que l’action',
  longTitle: 'raccourcis les titres trop longs (le reste dans les détails)',
  stale: 'pour les tâches en retard depuis plus d’une semaine, propose une nouvelle date réaliste',
  criticalNoDate: 'cale les tâches critiques sans date sur un créneau proche',
  overlap: 'décale les tâches calées qui se chevauchent aujourd’hui',
  overload: 'repousse à plus tard ce qui peut attendre pour que la journée tienne',
  tooManyToday: 'repousse à plus tard ce qui peut attendre aujourd’hui',
  projectEmpty: 'propose la prochaine tâche de chaque projet actif qui n’en a pas',
}

/** La consigne envoyée à l'IA pour corriger, et les objets concernés. */
export function fixRequest(findings: Finding[]): { text: string; focus: Target[] } | null {
  const ids = new Set(aiFixableTaskIds(findings))
  const focus: Target[] = []
  for (const f of findings) {
    if (f.fix !== 'ai') continue
    for (const it of f.items) {
      if (it.type === 'task' && ids.has(it.id) && !focus.some((x) => x.id === it.id)) focus.push({ type: 'task', id: it.id, label: it.label })
      if ((it.type === 'note' || it.type === 'project') && focus.length < 30 && !focus.some((x) => x.id === it.id)) focus.push({ type: it.type, id: it.id, label: it.label })
    }
  }
  const asks = [...new Set(findings.filter((f) => f.fix === 'ai' && FIX_PROMPT[f.id]).map((f) => FIX_PROMPT[f.id]))]
  if (!asks.length || !focus.length) return null
  return { text: `Contrôle des données : ${asks.join(' ; ')}. Ne crée pas de tâche qui reprend cette consigne. Ne découpe aucune tâche en étapes (pas de breakdown).`, focus }
}

/** Corrections sans IA : doublons fusionnés, consignes retirées des titres, dépendances mortes. Une phrase par famille. */
export async function fixLocal(list: Finding[]): Promise<string[]> {
  const parts: string[] = []
  if (list.some((f) => f.id === 'duplicates' || f.id === 'instructionTitle')) {
    const t = await tidyTasks()
    if (t.removed) parts.push(`${t.removed} doublon${t.removed > 1 ? 's' : ''} fusionné${t.removed > 1 ? 's' : ''}`)
    if (t.repaired) parts.push(`${t.repaired} titre${t.repaired > 1 ? 's' : ''} réparé${t.repaired > 1 ? 's' : ''}`)
  }
  if (list.some((f) => f.id === 'brokenDependency')) {
    const db = currentDb()
    const all = await db.tasks.toArray()
    const alive = new Set(all.filter((t) => !t.deletedAt).map((t) => t.id))
    let n = 0
    for (const t of all) {
      const keep = (t.blockedBy ?? []).filter((b) => alive.has(b))
      if (t.blockedBy && keep.length !== t.blockedBy.length) { await db.tasks.update(t.id, { blockedBy: keep.length ? keep : undefined }); n++ }
    }
    if (n) parts.push(`${n} dépendance${n > 1 ? 's' : ''} morte${n > 1 ? 's' : ''} retirée${n > 1 ? 's' : ''}`)
  }
  return parts
}

/**
 * V0.46 : « Corriger avec Jarvis » passe par l'hygiène des données : la forme corrigée seule, le fond proposé à cocher.
 */
export async function fixData(findings?: Finding[]): Promise<{ message: string; journalId?: string; undo?: () => Promise<void> }> {
  const { runHygiene } = await import('./hygiene')
  const r = await runHygiene(findings ? { findings } : {})
  return { message: r.message, ...(r.journalId ? { journalId: r.journalId } : {}), ...(r.undo ? { undo: r.undo } : {}) }
}

/**
 * Contrôle du jour : au plus une fois par jour, ou forcé (« Jarvis, contrôle des données »).
 * Écrit une entrée dans la conversation avec les choix « Corriger avec l'IA » / « Voir le détail ».
 */
export async function dailyDataCheck(opts: { force?: boolean; said?: string; ai?: boolean } = {}): Promise<{ check: DataCheck; message: string; journalId?: string } | null> {
  const now = new Date()
  if (!opts.force && !nextCheckDue(await getMeta<string>('dataCheckJournaledAt'), now)) return null
  let check = await computeDataCheck(now)
  await setMeta('dataCheckJournaledAt', nowIso())
  // V0.46 : l'hygiène passe tous les jours, quelle que soit l'autonomie : la forme corrigée seule, le fond à cocher
  let did = ''
  let proposed = 0
  if (opts.ai !== false && check.findings.some((f) => f.fix !== 'manual')) {
    const { runHygiene } = await import('./hygiene')
    const h = await runHygiene({ findings: check.findings, now }).catch(() => null)
    if (h) {
      did = h.done.length ? ` Fait seul : ${h.done.join(', ')}.` : ''
      proposed = h.proposed
      if (h.proposed) did += ` ${h.proposed} changement${h.proposed > 1 ? 's' : ''} à valider juste au-dessus.`
      check = (await getMeta<DataCheck>('dataCheck')) ?? check
    }
  }
  if (!check.findings.length && !opts.force && !did) return { check, message: checkSummary([]) }
  const message = `${checkSummary(check.findings)} Santé des données : ${check.score}/100.${did}`
  const left = check.findings.length > 0
  // Rien de préparé (IA coupée, hors ligne) alors qu'il reste de quoi faire : on peut relancer à la main
  const retry = !proposed && check.findings.some((f) => f.fix === 'ai')
  const id = uid()
  await addJournal({
    id, at: new Date(now.getTime() + 1).toISOString(), said: opts.said ?? 'Contrôle quotidien des données', kind: 'command', reply: message, ok: true, source: 'check',
    ...(left ? { clarify: { question: 'Que veux-tu faire ?', options: retry ? [CHECK_FIX, CHECK_SEE] : [CHECK_SEE] } } : {}),
  })
  return { check, message, journalId: id }
}

export const DATA_CHECK_ASK = /\b(?:contr[ôo]les?|v[ée]rifie|check[- ]?up|bilan)\b.*\bdonn[ée]es\b|\bsant[ée] des donn[ée]es\b|\b(?:cherche|trouve|rep[èe]re)(?:[- ]moi)? les (?:incoh[ée]rences|contradictions|infos? p[ée]rim[ée]es)\b/i

/**
 * Contrôle de cohérence des notes (V0.22), au plus une fois par semaine (ou forcé) : l'IA relit les phrases
 * qui portent une décision ou un fait précis et signale contradictions et infos périmées.
 */
export async function coherenceCheck(ep: import('./ai').AiEndpoint | null, opts: { force?: boolean; now?: Date; fetchImpl?: typeof fetch } = {}): Promise<number | null> {
  const now = opts.now ?? new Date()
  const last = await getMeta<{ at: string }>('coherence')
  if (!ep) return null
  if (!opts.force && last && now.getTime() - new Date(last.at).getTime() < 7 * 864e5) return null
  const N = await import('./notesAi')
  const st = N.statementsOf(await currentDb().notes.toArray())
  const issues = await N.findIssues(ep, st, now, opts.fetchImpl)
  if (issues === null) return null
  await setMeta('coherence', { at: now.toISOString(), issues })
  return issues.length
}
