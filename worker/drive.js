/**
 * V0.37 : copie du résumé du widget dans ton Google Drive, pour le widget Claude de l'iPhone.
 * Le widget Claude ne peut pas garder la clé du Cockpit ; il lit ce fichier avec le connecteur Google Drive
 * de ton compte Claude. Le Worker n'a que le droit « drive.file » : il ne voit que les fichiers qu'il a créés.
 * Un seul fichier, « Cockpit widget.json », réécrit à chaque résumé (au plus une fois par changement).
 */
import { googleAccess, mailDigestCounts, mailState, saveMailState } from './mailcenter.js'

export const DRIVE_FILE = 'Cockpit widget.json'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files'

/** Le compte Google connecté pour le Drive (« Connecter Google Drive » dans le Cockpit), distinct des boîtes e-mail. */
export async function driveAccount(db) {
  const d = await mailState(db, 'drive')
  return d.refresh && d.user ? d : null
}

/**
 * V1.03 : seulement ce que le widget Claude affiche, sans emoji. Le connecteur Google Drive de Claude rend un emoji de
 * 4 octets en un seul signe et coupe d'autant la fin du fichier : le « 🔁 » des cartes Rappels (V0.96) rendait le
 * résumé illisible, et le widget restait figé. Le casier « widget » (Scriptable), lui, garde tout.
 */
const plain = (v) => JSON.parse(JSON.stringify(v), (_, x) => (typeof x === 'string' ? x.replace(/[\u{10000}-\u{10ffff}\u200d\ufe0f]/gu, '').trim() : x))
export function mirrorContent(snap, mail) {
  const { at, day, focus, next, late, wait, threads, ends, lock } = snap
  return plain({ at, day, focus, next, late, wait, threads, ends, lock: lock?.map(({ t, f, d, k }) => ({ t, f, d, k })), mail })
}
/** Empreinte courte, pour ne réécrire le fichier que s'il change. */
const print = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return `${s.length}:${h.toString(36)}` }

/**
 * V1.03 : tous les quarts d'heure, Cockpit fermé : le fichier suit les e-mails relevés, et un dépôt qui a échoué est refait.
 * Rien de nouveau : aucun appel à Google.
 */
export async function refreshMirror(env, fetchImpl = fetch, now = new Date()) {
  const acc = await driveAccount(env.DB)
  if (!acc) return { skipped: 'drive' }
  const row = await env.DB.prepare("SELECT body FROM entries WHERE box = 'widget' ORDER BY seq DESC LIMIT 1").first()
  if (!row?.body) return { skipped: 'empty' }
  try {
    return await mirrorWidget(env, row.body, fetchImpl, now, true)
  } catch (e) {
    await saveMailState(env.DB, 'drive', { ...acc, error: String(e?.message ?? e).slice(0, 200) })
    return { skipped: 'error' }
  }
}

/** Résumé du Cockpit + compteurs e-mails du Worker, écrit dans le Drive. Sans compte Drive : rien. */
export async function mirrorWidget(env, body, fetchImpl = fetch, now = new Date(), ifChanged = false) {
  const acc = await driveAccount(env.DB)
  if (!acc) return { skipped: 'drive' }
  let snap
  try { snap = JSON.parse(body) } catch { return { skipped: 'json' } }
  const mail = await mailDigestCounts(env.DB, now)
  const data = mirrorContent(snap, mail)
  const sig = print(JSON.stringify(data))
  if (ifChanged && sig === acc.sig && !acc.error) return { skipped: 'same' }
  const content = JSON.stringify({ ...data, mirroredAt: now.toISOString() })
  const token = await googleAccess(env, acc.refresh, fetchImpl)
  const auth = { Authorization: `Bearer ${token}` }
  const save = (patch) => saveMailState(env.DB, 'drive', { ...acc, ...patch })
  if (acc.fileId) {
    const r = await fetchImpl(`${UPLOAD}/${encodeURIComponent(acc.fileId)}?uploadType=media`, { method: 'PATCH', headers: { ...auth, 'Content-Type': 'application/json; charset=UTF-8' }, body: content })
    if (r.ok) { await save({ wrote: now.toISOString(), error: '', sig }); return { ok: true, fileId: acc.fileId, updated: true } }
    if (r.status !== 404) throw new Error(`Drive : erreur ${r.status}`)
  }
  // Première fois (ou fichier supprimé) : on le crée
  const boundary = `cockpit${Date.now().toString(36)}`
  const meta = JSON.stringify({ name: DRIVE_FILE, mimeType: 'application/json', description: 'Résumé du Cockpit pour le widget Claude de l’iPhone. Réécrit par le Cockpit : ne pas modifier.' })
  const multipart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${content}\r\n--${boundary}--`
  const r = await fetchImpl(`${UPLOAD}?uploadType=multipart&fields=id`, { method: 'POST', headers: { ...auth, 'Content-Type': `multipart/related; boundary=${boundary}` }, body: multipart })
  if (!r.ok) throw new Error(`Drive : erreur ${r.status}`)
  const { id } = await r.json()
  await save({ fileId: id, wrote: now.toISOString(), error: '', sig })
  return { ok: true, fileId: id, created: true }
}
