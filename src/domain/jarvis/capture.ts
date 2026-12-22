/**
 * Captures partagées (V0.10) : photos, captures d'écran, e-mails, liens envoyés par la feuille de
 * partage « Vers Cockpit ». Le Worker les dépose sous la forme :
 *
 *   Jarvis <consigne dictée ou tapée, peut être vide>
 *   ---
 *   <contenu : texte des images lu par l'IA, texte de l'e-mail, lien…>
 *
 * Ici : ce qui se décide sans IA (« note ça pour la Thaïlande » → note dans le projet),
 * et la note de secours qui garantit que rien ne se perd.
 */
import { findProject, isJarvisText, parseCommand, stripWake, type Command, type Ctx } from './parse'

export interface Capture { consigne: string; contenu: string }

/** Marqueur que l'IA met à la place du contenu complet (recopié ici, pas par le modèle). */
export const CONTENT_MARK = '@contenu'
/** Consigne des e-mails relevés par la boîte aux lettres (même texte que worker/mail.js). */
export const MAIL_CONSIGNE = 'trie cet e-mail'

export function splitCapture(text?: string): Capture | null {
  if (!text || !isJarvisText(text)) return null
  const m = text.match(/^([^\n]*)\n-{3,}[ \t]*\n([\s\S]*)$/)
  if (!m) return null
  const contenu = m[2].trim()
  return contenu ? { consigne: stripWake(m[1]), contenu } : null
}

/**
 * V0.48.1 : « IMG_4827 », « IMG_4827.HEIC », « FullSizeRender.jpg » : le nom d'une photo, pas son contenu
 * (« Obtenir le texte de l'entrée » ou un rappel ne donnent que ça). Même règle que worker/mailbox.js.
 */
export function isPhotoName(t?: string): boolean {
  const lines = String(t ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  return lines.length > 0 && lines.every((l) => /^(?:IMG|IMG_E|DSC[A-Z]?|PXL|MVIMG)_?\d[\d_]*(?:\.\w{3,4})?$|^FullSizeRender(?:\.\w{3,4})?$|^[\w\-. ]{1,60}\.(?:jpe?g|heic|heif|png|webp|gif|dng)$/i.test(l))
}

/** Une capture qui n'apporte que le nom d'une photo (la photo elle-même n'est pas arrivée). */
export function onlyPhotoName(item: { text?: string; attachmentId?: string }): boolean {
  if (item.attachmentId || !item.text) return false
  const shared = splitCapture(item.text)
  if (shared) return isPhotoName(shared.contenu)
  return !isJarvisText(item.text) && isPhotoName(item.text)
}

const TASKS = /(?:\bt[aâ]ches?\b|\b[àa] faire\b|\btodo\b|\bactions?\b|\bce que (?:je dois|j'ai [àa]) faire\b|\bqu'est-ce que je dois\b|\bextrai[st])/i
/** Consigne qui demande un événement (V0.13) : l'IA lit les dates et le lieu dans le contenu. */
const EVENT_WORDS = /\b(?:agenda|calendrier|calendar|[ée]v[ée]nements?|rdv|rendez-vous|billets?|r[ée]servation|invitation|convocation)\b/i
/**
 * V0.48 : seule une consigne qui dit « note » reste une note sans IA. « garde », « range », « Sri Lanka »… passent
 * par l'IA, qui sépare les adresses (liste) du savoir (note). Sans IA, la note de secours garde le projet.
 */
const NOTE_VERB = /^(?:note[rz]?|prends? note(?: de)?|m[ée]mo|en note)\b/i
/** Verbes de rangement : enlevés de la consigne pour trouver le projet visé. */
const KEEP_VERB = /^(?:garde[rz]?|retiens|range[rz]?|classe[rz]?|sauve(?:garde)?[rz]?|archive[rz]?|enregistre[rz]?|mets?|ajoute[rz]?|colle[rz]?)\b/i
const FILLER = /^(?:[çc]a|cela|ceci|ce|cette|ces|les infos?|l'info|tout [çc]a|tout|le tout|la photo|les photos|la capture|le mail|l'e-?mail|le message|ces infos?)\b\s*/i

/** « … pour (le projet) la Thaïlande » → le projet et la consigne sans cette fin. */
function projectTail(consigne: string, ctx: Ctx): { rest: string; projectId?: string } {
  const s = consigne.replace(/[’]/g, "'")
  const m = s.match(/\s*\b(?:pour|dans|au|aux|sur|côté|cote)\s+(?:le |la |les |l'|mon |ma |mes )?(?:projet\s+)?(.+?)\s*[.!]?$/i)
    ?? s.match(/\s*\bprojet\s+(.+?)\s*[.!]?$/i)
  if (m?.[1]) {
    const p = findProject(m[1], ctx)
    if (p) return { rest: s.slice(0, m.index).trim(), projectId: p.id }
  }
  if (ctx.projects.length && !NOTE_VERB.test(s) && !KEEP_VERB.test(s)) {
    const p = findProject(s, ctx, 0.6)
    if (p) return { rest: '', projectId: p.id }
  }
  return { rest: s.trim() }
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)

/** Titre lisible tiré du contenu : première ligne utile, sans Markdown. */
export function titleFrom(contenu: string, now: Date = new Date()): string {
  for (const raw of contenu.split('\n')) {
    const line = raw.replace(/^[\s>#*\-–—•]+/, '').replace(/\*\*|__|`/g, '').replace(/\|/g, ' ').replace(/\s+/g, ' ').trim()
    if (line.length < 3 || /^[-:\s]+$/.test(line) || /^\[.*\]$/.test(line) || /^(?:image suivante|— — —)/i.test(line)) continue
    return cap(line.length > 70 ? `${line.slice(0, 67).replace(/\s+\S*$/, '')}…` : line)
  }
  return `Capture du ${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}`
}

/**
 * V0.54 : un lien lu par la boîte aux lettres (Reel, publication, page web) devient une note qui garde le récap
 * des infos importantes et la source, pas la légende recopiée. null : le contenu n'est pas un lien lu.
 */
export function sharedNote(contenu: string, now: Date = new Date()): { title: string; body: string; url: string } | null {
  const head = contenu.match(/^\[(?:Reel Instagram|Publication Instagram|Page web) : (https?:\/\/\S+)\]/)
  if (!head) return null
  const url = head[1]
  const field = (k: string) => contenu.match(new RegExp(`^${k} : (.+)$`, 'm'))?.[1]?.trim()
  const recap = contenu.match(/^Récap :\n([\s\S]*?)\nFin du récap\./m)?.[1]?.trim()
  const author = (field('Description') ?? field('Titre') ?? '').match(/@[\w.]+/)?.[0]
  const source = `Source : ${author ? `${author} · ` : ''}${url}`
  if (recap) {
    const m = recap.match(/^#+\s*(.+)\n*/)
    const body = (m ? recap.slice(m[0].length) : recap).trim()
    return { title: cap((m?.[1] ?? field('Titre') ?? titleFrom(body, now)).slice(0, 80)), body: `${body}\n\n${source}`.trim(), url }
  }
  const rest = contenu.split('\n').filter((l, i) => !(i === 0 && l.startsWith('[')) && !/^(?:Titre|Site|Description) : /.test(l)).join('\n').trim()
  return { title: field('Titre') ?? titleFrom(rest, now), body: `${rest}\n\n${source}`.trim(), url }
}

/** Ce que la consigne demande, quand c'est clair sans IA. null : à confier à l'IA (ou note de secours). */
export function localCapture(c: Capture, ctx: Ctx, now: Date = new Date()): Command | null {
  const consigne = c.consigne.trim()
  // E-mail relevé par la boîte aux lettres (V0.27) : c'est à l'IA de comprendre la situation
  if (!consigne || consigne === MAIL_CONSIGNE || TASKS.test(consigne) || EVENT_WORDS.test(consigne)) return null
  const { rest, projectId } = projectTail(consigne, ctx)
  // « garde ça », « range pour le Sri Lanka », « Sri Lanka » seul : l'IA choisit liste, note ou les deux
  if (KEEP_VERB.test(rest) || (!rest && projectId)) return null
  if (NOTE_VERB.test(rest)) {
    const what = rest.replace(NOTE_VERB, '').replace(/^\s*(?:que|qu'|de|d'|en note|dans les notes)\s*/i, '').replace(FILLER, '').replace(/^[\s:,-]+|[\s:,.-]+$/g, '').trim()
    const read = sharedNote(c.contenu, now)
    const title = what.length >= 3 ? cap(what).slice(0, 80) : read?.title ?? titleFrom(c.contenu, now)
    return { kind: 'note', title, body: read?.body ?? c.contenu, projectId, tags: [] }
  }
  const cmd = parseCommand(consigne, ctx, now)
  if (cmd?.kind === 'task') return { ...cmd, details: c.contenu.slice(0, 4000) }
  if (cmd?.kind === 'note') return { ...cmd, body: `${cmd.body}\n\n${c.contenu}`.trim() }
  return null
}

/** Rien n'est perdu : le contenu devient une note (dans le projet nommé, s'il y en a un). */
export function fallbackNote(c: Capture, ctx: Ctx, now: Date = new Date()): Command {
  const { projectId } = c.consigne ? projectTail(c.consigne, ctx) : { projectId: undefined }
  const read = sharedNote(c.contenu, now)
  const contenu = read?.body ?? c.contenu
  const body = c.consigne ? `Consigne : ${c.consigne}\n\n${contenu}` : contenu
  return { kind: 'note', title: read?.title ?? titleFrom(c.contenu, now), body, projectId, tags: [] }
}

/** Remplace le marqueur « @contenu » de l'IA par le contenu complet. */
export function fillContent(cmds: Command[], contenu: string): Command[] {
  const fill = (s?: string) => (s && s.includes(CONTENT_MARK) ? s.replace(CONTENT_MARK, contenu) : s)
  return cmds.map((c) => {
    if (c.kind === 'note') return { ...c, body: c.body.trim() ? fill(c.body)! : contenu }
    if (c.kind === 'task' && c.details) return { ...c, details: fill(c.details) }
    return c
  })
}
