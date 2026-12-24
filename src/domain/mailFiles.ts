/**
 * V0.31.2 : billets et confirmations des e-mails joints à ce que Jarvis en a tiré.
 *
 * Exemple : la réservation d'un bus. Jarvis crée l'événement « Bus Paris → Lille » (et la tâche « être à la gare »),
 * puis le Cockpit récupère le PDF du billet : il est rangé dans les documents du projet, joint aux tâches créées,
 * et l'événement du Calendrier de l'iPhone reçoit dans ses notes un lien privé pour ouvrir le billet.
 *
 * La boîte aux lettres signale les fichiers d'un e-mail par une dernière ligne
 * « [cockpit-mail <id> 0:<type>:<nom> …] », lue ici et jamais montrée à l'IA.
 */
import { currentDb } from './actions'
import type { Undo } from './actions/undo'
import { getDrafts, updateEvent } from './calendar'
import { suggestProject } from './notes/organize'
import type { MailAttachment } from './mail'

export interface MailRef { id: string; files: MailAttachment[] }

const REF = /\n?\[cockpit-mail (\S+)((?: \d+:\S*:\S+)*)\]\s*$/

export function mailRef(text: string): MailRef | null {
  const m = REF.exec(text)
  if (!m) return null
  const files = m[2].trim().split(' ').filter(Boolean).map((f) => {
    const [i, type, name] = f.split(':')
    return { index: Number(i), type: decodeURIComponent(type), name: decodeURIComponent(name), size: 0 }
  })
  return { id: m[1], files }
}

export const stripMailRef = (text: string) => text.replace(REF, '').trimEnd()

/** Seuls les documents utiles suivent (PDF, images) : pas les logos ni les fichiers de calendrier. */
const useful = (f: MailAttachment) => /pdf|image\/(png|jpe?g|heic|webp)/i.test(f.type) || /\.(pdf|png|jpe?g|heic)$/i.test(f.name)

/**
 * Après l'exécution d'un plan tiré d'un e-mail : joint ses fichiers aux tâches et événements créés depuis `since`.
 * Sans rien de créé, on ne fait rien (les fichiers restent à ranger depuis l'écran E-mails).
 */
export async function attachMailFiles(contenu: string, since: string): Promise<{ count: number; project?: string; undo?: Undo }> {
  const ref = mailRef(contenu)
  const files = ref?.files.filter(useful).slice(0, 3) ?? []
  if (!ref || !files.length) return { count: 0 }
  const db = currentDb()
  const tasks = await db.tasks.filter((t) => !t.deletedAt && t.createdAt >= since).toArray()
  const events = (await getDrafts()).filter((d) => d.createdAt >= since && !d.taskId)
  if (!tasks.length && !events.length) return { count: 0 }
  const subject = /^Objet ?: (.+)$/m.exec(contenu)?.[1]?.trim() ?? 'E-mail'
  const from = /^De ?: (.+)$/m.exec(contenu)?.[1]?.trim() ?? ''
  const projects = await db.projects.filter((p) => !p.deletedAt && p.status !== 'done').toArray()
  // Le projet des tâches créées ; sinon le document trouve le sien d'après son texte (docFiling.ts)
  const projectId = tasks.find((t) => t.projectId)?.projectId ?? suggestProject({ title: subject, body: contenu.slice(0, 600) }, projects)?.id
  const { fileMailAttachment } = await import('./mail')
  const links: string[] = []
  const attIds: string[] = []
  const undos: Undo[] = []
  let project: string | undefined
  let n = 0
  // « Bus Paris → Lille » dit mieux le document que l'objet de l'e-mail ; à plusieurs fichiers, chacun garde le sien
  const made = files.length === 1 ? events[0]?.title : undefined
  for (const f of files) {
    try {
      const r = await fileMailAttachment({ id: ref.id, subject, from, at: new Date().toISOString() }, f, projectId, { publish: events.length > 0, ...(made ? { made } : {}) })
      if (r.undo) undos.push(r.undo)
      project ??= r.project?.name
      if (r.attachmentId) attIds.push(r.attachmentId)
      if (r.url) links.push(`📎 ${f.name} : ${r.url}`)
      n++
    } catch { /* fichier trop lourd ou boîte injoignable : il reste à ranger depuis E-mails */ }
  }
  for (const t of tasks) if (attIds.length) await db.tasks.update(t.id, { attachmentIds: [...(t.attachmentIds ?? []), ...attIds] })
  for (const e of events) if (links.length) await updateEvent(e.id, { notes: [e.notes?.trim(), ...links].filter(Boolean).join('\n') })
  return { count: n, ...(project ? { project } : {}), ...(undos.length ? { undo: async () => { for (const u of undos) await u() } } : {}) }
}
