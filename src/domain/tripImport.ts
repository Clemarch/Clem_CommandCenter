/**
 * Range un carnet de voyage (voir trip.ts) dans le Cockpit, et le met à jour version après version.
 * Mémoire : meta « trips » { clé du voyage → projet, version, notes et tâches déjà créées }.
 */
import { abroad, countriesIn, projectCountries, projectOfCountry } from './countries'
import { createProject, createTask, currentDb, getMeta, saveNote, setMeta, setNoteMeta } from './actions'
import { applyMatrixRules } from './rules/matrix'
import { UndoLog, type Undo } from './actions/undo'
import { bestMatch } from './jarvis/parse'
import { slug, type Trip, type TripDay } from './trip'
import { carryEdits, dayProgram, diffDays, goneFor, tripOn, type Gone, type ProgramEdit } from './program'

export interface TripRecord {
  key: string
  title: string
  version?: number
  projectId: string
  start?: string
  end?: string
  notes: Record<string, string>
  tasks: Record<string, string>
  /** Titre donné à chaque tâche au dernier rangement : une tâche que tu as renommée n'est plus réécrite. */
  taskTitles?: Record<string, string>
  /** V0.81 : titres rendus plus clairs par Jarvis : la même phrase du carnet garde son titre clair d'une version à l'autre. */
  clear?: Record<string, { from: string; to: string; /** V0.86 : la limite que Jarvis a tirée du carnet, quand la phrase n'en donne pas. */ deadline?: string }>
  /** Les jours (titre, nuit, programme), pour la carte « En voyage » de l'accueil : plus de note par jour. */
  days?: Array<{ date: string; label: string; title: string; sleep?: string; place?: string; holiday?: boolean; body?: string; noteKey?: string }>
  /** PDF du carnet gardé sur l'iPhone (pièce jointe), pour le lire dans le Cockpit. */
  pdfId?: string
  importedAt: string
  /** V0.52 : version du PDF gardé, et les versions d'avant (5 au plus), encore lisibles. */
  pdfVersion?: number
  old?: Array<{ version?: number; pdfId: string }>
  /** V0.71 : le programme des versions d'avant (5 au plus) : ce qu'elles avaient mis dans le Calendrier se reconnaît même sans leur PDF. */
  before?: Array<Pick<TripRecord, 'version' | 'start' | 'end' | 'days'>>
  /** V0.52 : retouches dites à Jarvis (« le bus est à 9h »), par-dessus le carnet. */
  edits?: ProgramEdit[]
  /** V0.73 : ce que tu as retiré du voyage, respecté par toutes les versions suivantes. */
  gone?: Gone[]
  /** V0.52 : ce qui a changé depuis la version d'avant. */
  diff?: { from?: number; lines: string[] }
}

/** Range le PDF d'un carnet ; celui d'une autre version rejoint les anciennes. */
export function withPdf(rec: TripRecord, pdfId: string): TripRecord {
  const old = rec.pdfId && rec.pdfId !== pdfId && rec.pdfVersion !== rec.version ? [{ ...(rec.pdfVersion ? { version: rec.pdfVersion } : {}), pdfId: rec.pdfId }, ...(rec.old ?? [])].slice(0, 5) : rec.old
  return { ...rec, pdfId, ...(rec.version ? { pdfVersion: rec.version } : {}), ...(old?.length ? { old } : {}) }
}

export interface TripImport {
  ok: boolean
  message: string
  undo?: Undo
  projectId?: string
  /** La clé du voyage mis à jour : celle de sa première version, même si le titre a changé. */
  tripKey?: string
  essentialsNoteId?: string
}

const MONTH = /^(?:janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)$/
const FILLER = new Set('itineraire itineraires voyage carnet guide programme sejour circuit vacances version jour jours nuit nuits par du au de des le la les l d en et a aux dans pour final finale maj nouveau nouvelle lundi mardi mercredi jeudi vendredi samedi dimanche'.split(' '))
/** Ce que le titre d'un voyage nomme, sans dates ni version : « # Itinéraire Maroc, 26 au 31 décembre 2026 » → « maroc ». */
export const destinationOf = (title: string): string => slug(title).split('-').filter((w) => w && !FILLER.has(w) && !MONTH.test(w) && !/^v?\d+(?:er)?$/.test(w)).join('-')

type Span = { title: string; start?: string; end?: string }
const nights = (t: Span) => (Date.parse(t.end!) - Date.parse(t.start!)) / 864e5 + 1
/**
 * Le même voyage dans une autre version (V0.71) : même destination et mêmes dates, à peu près. Le titre change souvent
 * d'une version à l'autre (« … du 22 au 26 », puis « … du 22 au 27 ») ; un carnet d'étape, bien plus court, reste à part.
 */
export function sameTrip(a: Span, b: Span): boolean {
  if (!a.start || !a.end || !b.start || !b.end) return false
  const shared = (Math.min(Date.parse(a.end), Date.parse(b.end)) - Math.max(Date.parse(a.start), Date.parse(b.start))) / 864e5 + 1
  if (shared < Math.min(nights(a), nights(b)) / 2) return false
  const [x, y] = [destinationOf(a.title), destinationOf(b.title)]
  if (x && x === y) return true
  const [p, q] = [countriesIn(a.title), countriesIn(b.title)]
  return p.length > 0 && p.join() === q.join() && Math.min(nights(a), nights(b)) / Math.max(nights(a), nights(b)) >= 0.6
}
/** Les voyages déjà rangés dont `t` est une version, le plus récent d'abord. */
export const versionsOf = (trips: Record<string, TripRecord>, t: Span & { key: string }): TripRecord[] =>
  Object.values(trips).filter((r) => r.key === t.key || sameTrip(r, t)).sort((a, b) => b.importedAt.localeCompare(a.importedAt))

const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export async function getTrips(): Promise<Record<string, TripRecord>> {
  return (await getMeta<Record<string, TripRecord>>('trips')) ?? {}
}

/** Le voyage en cours (aujourd'hui entre le début et la fin), s'il y en a un. */
export async function currentTrip(now: Date = new Date()): Promise<TripRecord | null> {
  return tripOn(Object.values(await getTrips()), localDay(now))
}

const OVERVIEW = /coup d['’]œil|en bref|vue d['’]ensemble/i
const SKIPPED = /^sources?\b|^liens\b|^bibliographie/i

function essentialsBody(t: Trip): string {
  const overview = t.sections.find((s) => OVERVIEW.test(s.title) && s.body)
  return [
    t.subtitle,
    t.start && t.end ? `Du ${t.start.split('-').reverse().join('/')} au ${t.end.split('-').reverse().join('/')}` : '',
    t.versionLabel ? `${t.versionLabel}${t.changes ? ` : ${t.changes}` : ''}` : '',
    '',
    ...t.essentials.map((e) => `• ${e}`),
    ...(overview ? ['', `▸ ${overview.title}`, overview.body] : []),
  ].filter((x, i) => x !== undefined && (x !== '' || i > 0)).join('\n').trim()
}

const dayBlock = (d: TripDay) => [`▸ ${d.label} · ${d.title}`, d.holiday ? 'Jour férié.' : '', d.body].filter(Boolean).join('\n')

/**
 * Les notes : « L'essentiel » (avec le coup d'œil) puis une note par partie du carnet (pays, étape),
 * qui contient ses jours. Plus de note par jour ni de note « Sources » : le PDF reste lisible dans le Cockpit.
 */
export function tripNotes(t: Trip): Array<{ key: string; title: string; body: string }> {
  const out = [{ key: 'essentiel', title: `L'essentiel · ${t.title}`, body: essentialsBody(t) }]
  for (const s of t.sections) {
    if (OVERVIEW.test(s.title) || SKIPPED.test(s.title)) continue
    const days = t.days.filter((d) => d.section === s.title)
    if (!s.body && !days.length) continue
    out.push({ key: s.key, title: s.title, body: [s.body, ...days.map(dayBlock)].filter(Boolean).join('\n\n') })
  }
  const loose = t.days.filter((d) => !d.section || !out.some((n) => n.title === d.section))
  if (loose.length) out.push({ key: 'section:jour-par-jour', title: `Jour par jour · ${t.title}`, body: loose.map(dayBlock).join('\n\n') })
  return out
}

export async function importTrip(raw: Trip, now: Date = new Date()): Promise<TripImport> {
  const db = currentDb()
  const all0 = await getTrips()
  const versions = versionsOf(all0, raw)
  const rec = versions[0]
  const t = rec ? { ...raw, key: rec.key } : raw
  // V0.71 : d'autres versions rangées à part (avant, chaque titre faisait un voyage) : elles se fondent dans celle-ci
  const merged = versions.slice(1)
  const trips = Object.fromEntries(Object.entries(all0).filter(([k]) => !merged.some((m) => m.key === k)))
  if (rec && t.version && rec.version && t.version < rec.version) {
    return { ok: false, message: `« ${t.title} » version ${t.version} : plus ancienne que la ${rec.version} déjà rangée, ignorée` }
  }
  const log = new UndoLog()
  await log.track(db.meta as never, 'trips')

  // Projet : celui déjà lié, sinon un projet du même nom, sinon un nouveau
  const linked = rec?.projectId ? await db.projects.get(rec.projectId) : undefined
  let projectId = linked && !linked.deletedAt ? linked.id : undefined
  if (!projectId) {
    const projects = (await db.projects.toArray()).filter((p) => !p.deletedAt)
    projectId = bestMatch(t.title, projects, (p) => [p.name], 0.6)?.id
    // V0.51 : un carnet tiré d'un voyage déjà rangé (« Finlande » pendant « Europe — la suite ») va dans le même projet
    if (!projectId) {
      const around = Object.values(trips).find((o) => o.key !== t.key && o.start && o.end && t.start && t.end && o.start <= t.start && t.end <= o.end)
      projectId = projects.find((p) => p.id === around?.projectId)?.id
    }
  }
  let createdProject = false
  if (!projectId) {
    projectId = await createProject({ name: t.title, emoji: '✈️', startDate: t.start ? new Date(`${t.start}T00:00`).toISOString() : undefined, targetDate: t.end ? new Date(`${t.end}T00:00`).toISOString() : undefined, description: t.subtitle })
    log.created(db.projects as never, projectId)
    createdProject = true
  }

  // Notes : l'essentiel et une par partie (réécrites à chaque version)
  const notes = tripNotes(t)
  const noteIds: Record<string, string> = { ...(rec?.notes ?? {}) }
  let createdNotes = 0
  let changedNotes = 0
  let removedNotes = 0
  // Notes d'un rangement plus ancien qui n'existent plus (une par jour, « Sources ») : à la corbeille
  for (const [k, id] of Object.entries(noteIds)) {
    if (notes.some((n) => n.key === k)) continue
    const old = await db.notes.get(id)
    if (old && !old.deletedAt) {
      await log.track(db.notes as never, id)
      await db.notes.update(id, { deletedAt: now.toISOString(), updatedAt: now.toISOString() })
      removedNotes++
    }
    delete noteIds[k]
  }
  for (const id of merged.flatMap((m) => Object.values(m.notes))) {
    const old = await db.notes.get(id)
    if (!old || old.deletedAt || Object.values(noteIds).includes(id)) continue
    await log.track(db.notes as never, id)
    await db.notes.update(id, { deletedAt: now.toISOString(), updatedAt: now.toISOString() })
    removedNotes++
  }
  for (const n of notes) {
    const old = noteIds[n.key] ? await db.notes.get(noteIds[n.key]) : undefined
    if (old && !old.deletedAt) {
      if (old.title !== n.title || old.body !== n.body) {
        await saveNote({ id: old.id, title: n.title, body: n.body }, log)
        changedNotes++
      }
    } else {
      const saved = await saveNote({ title: n.title, body: n.body, projectId }, log)
      await setNoteMeta(saved.id, { tags: [...saved.tags, 'voyage'] })
      noteIds[n.key] = saved.id
      createdNotes++
    }
  }

  // Tâches : le haut de page, puis les « à faire » des jours qui ne sont pas passés
  const today = localDay(now)
  const isGone = (title: string, date?: string) => goneFor(rec?.gone, title, date)
  const todos = [
    ...t.todos.filter((x) => !x.deadline || x.deadline.slice(0, 10) >= today || new Date(x.deadline) >= now),
    ...t.days.filter((d) => d.date >= today).flatMap((d) => d.todos.filter((x) => !isGone(x.title, d.date))),
  ].filter((x) => !isGone(x.title))
  const taskIds: Record<string, string> = Object.assign({}, ...[...merged].reverse().map((m) => m.tasks), rec?.tasks)
  const taskTitles: Record<string, string> = Object.assign({}, ...[...merged].reverse().map((m) => m.taskTitles), rec?.taskTitles)
  // V0.54 : une étape dans un autre pays (« Tafraout », au Maroc) va dans le projet de ce pays, s'il existe
  const all = await db.projects.toArray()
  const home = projectCountries(all.find((p) => p.id === projectId) ?? { name: t.title })
  const placed = (title: string) => { const c = abroad(title, home); return (c && projectOfCountry(c, all)?.id) || projectId }
  const clear: NonNullable<TripRecord['clear']> = Object.assign({}, ...[...merged].reverse().map((m) => m.clear), rec?.clear)
  const titleOf = (x: { key: string; title: string }) => (clear[x.key]?.from === x.title ? clear[x.key].to : x.title)
  let createdTasks = 0
  let updatedTasks = 0
  for (const x0 of todos) {
    // Le lieu se lit dans la phrase du carnet, le titre peut l'avoir laissé aux détails
    const kept = clear[x0.key]?.from === x0.title ? clear[x0.key] : undefined
    const x = { ...x0, title: titleOf(x0), ...(kept?.deadline && !x0.deadline && !x0.dueAt ? { deadline: kept.deadline } : {}) }
    const existing = taskIds[x.key] ? await db.tasks.get(taskIds[x.key]) : undefined
    if (existing) {
      // Déjà là : jamais recréée (même faite). Encore à faire et pas renommée par toi : titre, niveaux et dates suivent le carnet
      const untouched = taskTitles[x.key] === undefined || existing.title === taskTitles[x.key]
      if (existing.status === 'active' && !existing.deletedAt && untouched) {
        const patch = {
          title: x.title, details: x.details, dueAt: x.dueAt, hardDeadline: x.deadline, windowEnd: x.windowEnd,
          importance: existing.importanceSource === 'user' && existing.importance > 0 ? existing.importance : x.importance,
          importanceSource: existing.importanceSource === 'user' && existing.importance > 0 ? existing.importanceSource : 'rule' as const,
        }
        const changed = (Object.keys(patch) as Array<keyof typeof patch>).some((k) => existing[k] !== patch[k])
        if (changed) {
          await log.track(db.tasks as never, existing.id)
          await db.tasks.put(applyMatrixRules({ ...existing, ...patch, updatedAt: now.toISOString() }, now))
          updatedTasks++
        }
      }
      taskTitles[x.key] = existing.status === 'active' && untouched ? x.title : taskTitles[x.key] ?? existing.title
      continue
    }
    taskIds[x.key] = await createTask({ title: x.title, details: x.details, dueAt: x.dueAt, hardDeadline: x.deadline, windowEnd: x.windowEnd, importance: x.importance, projectId: placed(x0.title), tags: ['voyage'] }, log)
    // Niveau posé par le carnet, pas par toi : les règles peuvent encore le monter
    await db.tasks.update(taskIds[x.key], { importanceSource: 'rule' })
    taskTitles[x.key] = x.title
    createdTasks++
  }

  // V0.71 : une tâche née d'une version d'avant, que la nouvelle ne demande plus et que tu n'as pas touchée, s'en va
  let droppedTasks = 0
  const asked = [...t.todos, ...t.days.flatMap((d) => d.todos)]
  const wanted = new Set(asked.map((x) => x.key))
  const known = new Set(asked.map(titleOf))
  // V0.86 : « clé#2 » : la seconde action d'une phrase séparée en deux reste tant que la phrase ne change pas
  for (const k of Object.keys(taskIds)) if (k.includes('#') && asked.some((x) => x.key === k.split('#')[0] && x.title === clear[k]?.from)) wanted.add(k)
  if (rec) {
    for (const [k, id] of Object.entries(taskIds)) {
      const old = await db.tasks.get(id)
      if (wanted.has(k) || !old || old.deletedAt || old.status !== 'active' || old.importanceSource === 'user' || old.title !== taskTitles[k] || known.has(old.title)) continue
      await log.track(db.tasks as never, id)
      await db.tasks.update(id, { deletedAt: now.toISOString(), updatedAt: now.toISOString() })
      delete taskIds[k]
      droppedTasks++
    }
  }

  const noteOfDay = (d: TripDay) => notes.find((n) => n.title === d.section)?.key ?? (noteIds['section:jour-par-jour'] ? 'section:jour-par-jour' : undefined)
  const edits = carryEdits(rec?.edits ?? [], t.days, rec?.gone)
  const changes = rec?.days && rec.version !== t.version ? diffDays(rec.days, t.days, today) : []
  const moved = rec?.days?.length && (rec.version !== t.version || diffDays(rec.days, t.days, '0000').length > 0 || rec.start !== t.start || rec.end !== t.end)
  const before = [...(moved ? [rec] : []), ...merged].map(({ version, start, end, days }) => ({ ...(version ? { version } : {}), start, end, days })).concat((rec?.before ?? []) as never[]).slice(0, 5)
  const old = [...(rec?.old ?? []), ...merged.flatMap((m) => [...(m.pdfId ? [{ ...(m.version ? { version: m.version } : {}), pdfId: m.pdfId }] : []), ...(m.old ?? [])])].slice(0, 5)
  const next: TripRecord = {
    key: t.key, title: t.title, version: t.version ?? rec?.version, projectId, start: t.start, end: t.end, notes: noteIds, tasks: taskIds, taskTitles, ...(Object.keys(clear).length ? { clear } : {}),
    days: t.days.map((d) => ({ date: d.date, label: d.label, title: d.title, ...(d.sleep ? { sleep: d.sleep } : {}), ...(d.place ? { place: d.place } : {}), ...(d.holiday ? { holiday: true } : {}), body: d.body, ...(noteOfDay(d) ? { noteKey: noteOfDay(d) } : {}) })),
    ...(rec?.pdfId ? { pdfId: rec.pdfId } : {}), ...(rec?.pdfId && (rec.pdfVersion ?? rec.version) ? { pdfVersion: rec.pdfVersion ?? rec.version } : {}), ...(old.length ? { old } : {}), ...(before.length ? { before } : {}),
    ...(edits.kept.length ? { edits: edits.kept } : {}), ...(edits.gone.length ? { gone: edits.gone } : {}),
    ...(changes.length ? { diff: { ...(rec?.version ? { from: rec.version } : {}), lines: changes } } : rec?.diff && rec.version === t.version ? { diff: rec.diff } : {}),
    importedAt: now.toISOString(),
  }
  await setMeta('trips', { ...trips, [t.key]: next })

  const v = t.version ? ` v${t.version}` : ''
  const message = !rec
    ? `Voyage « ${t.title} »${v} rangé : ${t.days.length} jours, ${notes.length} notes${createdTasks ? `, ${createdTasks} tâche${createdTasks > 1 ? 's' : ''} à faire` : ''}${createdProject ? ' (nouveau projet)' : ''}`
    : rec.version === t.version && !changedNotes && !createdNotes && !createdTasks && !updatedTasks && !removedNotes && !droppedTasks
      ? `« ${t.title} »${v} : déjà à jour`
      : `« ${t.title} » mis à jour${rec.version && t.version && rec.version !== t.version ? ` (v${rec.version} → v${t.version})` : ''} : ${changedNotes} note${changedNotes > 1 ? 's' : ''} modifiée${changedNotes > 1 ? 's' : ''}${createdNotes ? `, ${createdNotes} nouvelle${createdNotes > 1 ? 's' : ''}` : ''}${createdTasks ? `, ${createdTasks} nouvelle${createdTasks > 1 ? 's' : ''} tâche${createdTasks > 1 ? 's' : ''}` : ''}${updatedTasks ? `, ${updatedTasks} tâche${updatedTasks > 1 ? 's' : ''} précisée${updatedTasks > 1 ? 's' : ''}` : ''}${droppedTasks ? `, ${droppedTasks} tâche${droppedTasks > 1 ? 's' : ''} périmée${droppedTasks > 1 ? 's' : ''} en moins` : ''}${removedNotes ? `, ${removedNotes} note${removedNotes > 1 ? 's' : ''} en moins` : ''}${t.changes ? `. ${t.changes.slice(0, 140)}${t.changes.length > 140 ? '…' : ''}` : ''}`
  const lost = edits.lost.length ? `. À revoir, ta retouche ne correspond plus au nouveau carnet : ${edits.lost.map((e) => e.title).slice(0, 3).join(', ')}` : ''
  // V0.73 : le carnet propose encore un lieu que tu as retiré : dit, jamais remis
  const back = rec?.version === t.version ? [] : [...new Set(t.days.flatMap((d) => [d.title, ...dayProgram(d).map((p) => p.title)].flatMap((x) => isGone(x, d.date)?.place ?? [])))]
  const kept = back.length ? `. J’ai laissé de côté ${back.join(', ')}, que tu avais retiré du voyage` : ''
  return { ok: true, message: `${message}${kept}${lost}`, undo: () => log.undo(), projectId, tripKey: t.key, essentialsNoteId: noteIds.essentiel }
}
