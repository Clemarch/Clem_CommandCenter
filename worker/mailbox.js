/**
 * Boîte aux lettres du Cockpit : un Worker Cloudflare (gratuit) + une base D1.
 *
 * Deux casiers :
 *   to-reminders  le Cockpit y dépose ce qui doit partir vers l'app Rappels
 *   to-cockpit    les Raccourcis y déposent captures, cochages et ajouts
 *   widget        le Cockpit y dépose le résumé du jour (lu par le widget Scriptable)
 *
 * Chaque côté dépose, relève, puis acquitte ce qu'il a traité (rien ne se perd
 * si un Raccourci échoue en cours de route).
 *
 *   GET  /health                         sans clé : « ok cockpit-mailbox 2 · base OK · clé OK » (ou ce qui manque)
 *   POST /box/<casier>[?replace=1]       dépose le corps (texte). replace=1 vide d'abord le casier
 *   GET  /box/<casier>[?format=json]     relève : texte + dernière ligne « #cursor:<n> », ou JSON
 *   POST /box/<casier>/ack?upto=<n>      efface ce qui a été relevé (jusqu'à n inclus)
 *
 *   GET  /ai/status                      « ok » si l'IA est configurée (secret GROQ_KEY)
 *   POST /ai/chat                        JSON { messages, json? } → réponse du modèle (Groq, gratuit)
 *   POST /ai/transcribe                  corps = audio → { text } (Whisper, français)
 *
 *   GET  /telegram/setup                 (V0.10, avec la clé) branche le bot Telegram « Jarvis » sur ce Worker
 *   POST /telegram                       appelé par Telegram (en-tête secret), sans la clé du Cockpit
 *
 * Clé : en-tête « Authorization: Bearer <clé> » ou paramètre « ?key=<clé> ».
 * Réglages Cloudflare : variable secrète TOKEN, liaison D1 nommée DB ;
 * pour Jarvis IA (V0.4), variable secrète GROQ_KEY (clé gratuite sur console.groq.com).
 * La clé Groq reste ici, jamais dans l'app. Bot Telegram (V0.10) : variable secrète TG_TOKEN (donnée par @BotFather).
 * Fichier autonome : on peut le coller tel quel dans l'éditeur du tableau de bord.
 */

const BOXES = new Set(['to-reminders', 'to-cockpit', 'widget', 'focus'])
const MAX_BODY = 64 * 1024
const MAX_PENDING = 500
const KEEP_DAYS = 30

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
}

const ready = new WeakSet()
async function ensureSchema(db) {
  if (ready.has(db)) return
  await db.prepare('CREATE TABLE IF NOT EXISTS entries (seq INTEGER PRIMARY KEY AUTOINCREMENT, box TEXT NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL)').run()
  await db.prepare('CREATE INDEX IF NOT EXISTS entries_box ON entries (box, seq)').run()
  ready.add(db)
}

function reply(body, status = 200, type = 'text/plain; charset=utf-8') {
  return new Response(body, { status, headers: { ...CORS, 'Content-Type': type, 'Cache-Control': 'no-store' } })
}

/** Comparaison à durée constante (évite de deviner la clé caractère par caractère). */
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !b) return false
  let diff = a.length ^ b.length
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  return diff === 0
}

function keyOf(request, url) {
  const h = request.headers.get('Authorization') || ''
  const m = h.match(/^Bearer\s+(.+)$/i)
  return m ? m[1].trim() : url.searchParams.get('key') || ''
}

const GROQ = 'https://api.groq.com/openai/v1'
const CHAT_MODELS = new Set(['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'])
const MAX_AUDIO = 20 * 1024 * 1024

async function countUsage(db, kind) {
  try {
    await db.prepare('CREATE TABLE IF NOT EXISTS ai_usage (day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, kind))').run()
    await db.prepare('INSERT INTO ai_usage (day, kind, n) VALUES (?, ?, 1) ON CONFLICT(day, kind) DO UPDATE SET n = n + 1').bind(new Date().toISOString().slice(0, 10), kind).run()
  } catch { /* le comptage ne doit jamais bloquer */ }
}

/** Jarvis IA : relais vers Groq. Le Worker ne garde ni les phrases ni l'audio, seulement un compteur par jour. */
async function handleAi(request, env, path, fetchImpl) {
  if (path === '/ai/status') {
    if (!env.GROQ_KEY) return reply('IA non configurée : ajoute le secret GROQ_KEY', 503)
    const { results = [] } = await env.DB.prepare("SELECT kind, n FROM ai_usage WHERE day = ?").bind(new Date().toISOString().slice(0, 10)).all().catch(() => ({ results: [] }))
    return reply(JSON.stringify({ ok: true, today: Object.fromEntries(results.map((r) => [r.kind, r.n])) }), 200, 'application/json; charset=utf-8')
  }
  if (request.method !== 'POST') return reply('Méthode refusée', 405)
  if (!env.GROQ_KEY) return reply('IA non configurée : ajoute le secret GROQ_KEY', 503)
  const auth = { Authorization: `Bearer ${env.GROQ_KEY}` }
  if (path === '/ai/chat') {
    let input
    try { input = await request.json() } catch { return reply('JSON invalide', 400) }
    const messages = Array.isArray(input?.messages) ? input.messages.slice(0, 12) : null
    if (!messages || JSON.stringify(messages).length > 24000) return reply('Messages invalides', 400)
    const model = CHAT_MODELS.has(input.model) ? input.model : (env.AI_MODEL || 'openai/gpt-oss-20b')
    const body = { model, messages, temperature: 0.1, max_completion_tokens: 1200, ...(input.json ? { response_format: { type: 'json_object' } } : {}) }
    const r = await fetchImpl(`${GROQ}/chat/completions`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    await countUsage(env.DB, 'chat')
    if (!r.ok) return reply(`IA : erreur ${r.status}${r.status === 429 ? ' (quota du jour atteint)' : ''}`, r.status === 429 ? 429 : 502)
    const j = await r.json()
    return reply(JSON.stringify({ content: j?.choices?.[0]?.message?.content ?? '', model }), 200, 'application/json; charset=utf-8')
  }
  if (path === '/ai/transcribe') {
    const audio = await request.arrayBuffer()
    if (!audio.byteLength) return reply('Audio vide', 400)
    if (audio.byteLength > MAX_AUDIO) return reply('Audio trop long', 413)
    const type = request.headers.get('Content-Type') || 'audio/mp4'
    const ext = type.includes('webm') ? 'webm' : type.includes('wav') ? 'wav' : type.includes('mpeg') ? 'mp3' : type.includes('ogg') ? 'ogg' : 'm4a'
    const form = new FormData()
    form.append('file', new Blob([audio], { type }), `memo.${ext}`)
    form.append('model', 'whisper-large-v3-turbo')
    form.append('language', 'fr')
    form.append('response_format', 'json')
    const r = await fetchImpl(`${GROQ}/audio/transcriptions`, { method: 'POST', headers: auth, body: form })
    await countUsage(env.DB, 'transcribe')
    if (!r.ok) return reply(`Transcription : erreur ${r.status}`, r.status === 429 ? 429 : 502)
    const j = await r.json()
    return reply(JSON.stringify({ text: String(j?.text ?? '').trim() }), 200, 'application/json; charset=utf-8')
  }
  return reply('Introuvable', 404)
}


// ─── Bot Telegram « Jarvis » (V0.10) ─────────────────────────────────────────
// Écrire ou envoyer un vocal au bot dépose « Jarvis <phrase> » dans le casier to-cockpit :
// le Cockpit l'exécute à sa prochaine ouverture (ou synchro). « J'ai quoi aujourd'hui ? » est
// répondu tout de suite à partir du résumé du jour déposé pour le widget.
// Seule la conversation liée (« /start <code> ») est écoutée ; le code vient de /telegram/setup.

const TG = 'https://api.telegram.org'

async function sha(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
/** Secret d'en-tête pour Telegram et code de liaison, dérivés de la clé du Cockpit (jamais la clé elle-même). */
async function tgSecrets(env) {
  const h = await sha('cockpit-telegram:' + env.TOKEN)
  return { header: h.slice(0, 48), code: String(parseInt(h.slice(48, 56), 16) % 1000000).padStart(6, '0') }
}

async function tgCall(env, method, body, fetchImpl) {
  const r = await fetchImpl(`${TG}/bot${env.TG_TOKEN}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return r.json().catch(() => ({ ok: false }))
}

async function boundChat(db) {
  const row = await db.prepare("SELECT body FROM entries WHERE box = 'tg-chat' ORDER BY seq DESC LIMIT 1").first()
  return row ? String(row.body) : null
}

async function deposit(db, text) {
  await db.prepare('INSERT INTO entries (box, at, body) VALUES (?, ?, ?)').bind('to-cockpit', new Date().toISOString(), text.slice(0, MAX_BODY)).run()
}

/** Réponse immédiate aux questions sur la journée, à partir du résumé du widget. */
async function todayAnswer(db) {
  const row = await db.prepare("SELECT body FROM entries WHERE box = 'widget' ORDER BY seq DESC LIMIT 1").first()
  if (!row) return null
  let s
  try { s = JSON.parse(row.body) } catch { return null }
  const lines = []
  if (s.next && s.next.length) lines.push('À venir : ' + s.next.map((n) => `${n.h} ${n.t}`).join(' · '))
  if (s.focus && s.focus.length) lines.push('Focus : ' + s.focus.map((f) => f.t).join(', '))
  if (s.late) lines.push(`${s.late} en retard`)
  if (s.inbox) lines.push(`${s.inbox} à trier dans l'Inbox`)
  if (s.alerts && s.alerts.length) lines.push(...s.alerts)
  const at = new Date(s.at)
  const old = Date.now() - at.getTime() > 6 * 3600e3
  return (lines.join('\n') || 'Rien de prévu, journée libre.') + (old ? '\n(Résumé un peu ancien : ouvre le Cockpit pour le rafraîchir.)' : '')
}

const TODAY_Q = /^(?:\/jour|\/aujourdhui|j'ai quoi(?: de pr[ée]vu)?(?: aujourd'hui| ce matin| cet apr[eè]s-midi| ce soir)?|quoi de pr[ée]vu(?: aujourd'hui)?|mon programme|ma journ[ée]e|r[ée]sum[ée](?: du jour)?|qu'est-ce que j'ai aujourd'hui)\s*\??$/i

async function transcribeTelegram(env, fileId, fetchImpl) {
  const f = await tgCall(env, 'getFile', { file_id: fileId }, fetchImpl)
  const path = f && f.result && f.result.file_path
  if (!path) return null
  const audio = await (await fetchImpl(`${TG}/file/bot${env.TG_TOKEN}/${path}`)).arrayBuffer()
  if (!audio.byteLength || audio.byteLength > MAX_AUDIO) return null
  const form = new FormData()
  form.append('file', new Blob([audio], { type: 'audio/ogg' }), 'vocal.ogg')
  form.append('model', 'whisper-large-v3-turbo')
  form.append('language', 'fr')
  form.append('response_format', 'json')
  const r = await fetchImpl(`${GROQ}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${env.GROQ_KEY}` }, body: form })
  await countUsage(env.DB, 'transcribe')
  if (!r.ok) return null
  const j = await r.json()
  return String((j && j.text) || '').trim() || null
}

async function handleTelegram(request, env, url, fetchImpl) {
  if (!env.TG_TOKEN) return reply('Bot non configuré : ajoute le secret TG_TOKEN', 503)
  const { header, code } = await tgSecrets(env)
  await ensureSchema(env.DB)
  if (url.pathname === '/telegram/setup') {
    if (!sameSecret(keyOf(request, url), env.TOKEN)) return reply('Clé refusée', 401)
    const me = await tgCall(env, 'getMe', {}, fetchImpl)
    if (!me || !me.ok) return reply('Telegram refuse le jeton TG_TOKEN : recopie-le depuis @BotFather', 502)
    const hook = await tgCall(env, 'setWebhook', { url: `${url.origin}/telegram`, secret_token: header, allowed_updates: ['message'] }, fetchImpl)
    if (!hook || !hook.ok) return reply('Telegram refuse le branchement du bot', 502)
    return reply(`ok · bot @${me.result.username} branché.\nDans Telegram, ouvre @${me.result.username} et envoie : /start ${code}`)
  }
  if (url.pathname !== '/telegram' || request.method !== 'POST') return reply('Introuvable', 404)
  if (!sameSecret(request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '', header)) return reply('Refusé', 401)
  let update
  try { update = await request.json() } catch { return reply('ok') }
  const msg = update && update.message
  if (!msg || !msg.chat) return reply('ok')
  const chat = String(msg.chat.id)
  const say = (text) => tgCall(env, 'sendMessage', { chat_id: chat, text }, fetchImpl)
  const text = String(msg.text || msg.caption || '').trim()
  const bound = await boundChat(env.DB)

  const start = text.match(/^\/start(?:@\w+)?\s*(\d{6})?$/)
  if (start) {
    if (start[1] && start[1] === code) {
      await env.DB.prepare("DELETE FROM entries WHERE box = 'tg-chat'").run()
      await env.DB.prepare('INSERT INTO entries (box, at, body) VALUES (?, ?, ?)').bind('tg-chat', new Date().toISOString(), chat).run()
      await say("C'est relié ✓ Écris-moi comme à Jarvis : « ajoute du lait aux courses », « appeler le plombier demain 18h », « note : … ». Les vocaux marchent aussi. « J'ai quoi aujourd'hui ? » te répond tout de suite.")
    } else if (chat !== bound) await say('Envoie « /start » suivi du code à 6 chiffres affiché par le Cockpit (Réglages › Synchro › Telegram).')
    return reply('ok')
  }
  if (chat !== bound) return reply('ok')

  if (/^\/(?:aide|help)$/i.test(text)) {
    await say("Tout ce que tu dis à Jarvis marche ici. Ça arrive dans le Cockpit à sa prochaine ouverture. « J'ai quoi aujourd'hui ? » : réponse immédiate. Vocal : transcrit (si l'IA est activée).")
    return reply('ok')
  }
  if (text && TODAY_Q.test(text.replace(/[’]/g, "'"))) {
    const a = await todayAnswer(env.DB)
    await say(a || "Je n'ai pas encore le résumé du jour : ouvre le Cockpit une fois.")
    return reply('ok')
  }

  let phrase = msg.text ? text : ''
  if (msg.voice || msg.audio) {
    if (!env.GROQ_KEY) { await say("Pour les vocaux, active l'IA (secret GROQ_KEY). En attendant, écris-moi."); return reply('ok') }
    const t = await transcribeTelegram(env, (msg.voice || msg.audio).file_id, fetchImpl)
    if (!t) { await say("Je n'ai pas réussi à transcrire ce vocal, réessaie ou écris-le."); return reply('ok') }
    phrase = t
  } else if (msg.photo || msg.document) {
    if (!text) { await say('Je ne garde que le texte : ajoute une légende à la photo.'); return reply('ok') }
    phrase = `note : ${text}`
  }
  if (!phrase) return reply('ok')
  await deposit(env.DB, `Jarvis ${phrase}`)
  await say(`${msg.voice || msg.audio ? `🎙 « ${phrase} »\n` : ''}Noté ✓ Jarvis s'en occupe à la prochaine ouverture du Cockpit.`)
  return reply('ok')
}

export async function handle(request, env, fetchImpl = fetch) {
  const url = new URL(request.url)
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (url.pathname === '/health') {
    const base = env.DB ? 'base OK' : 'base D1 manquante (liaison DB)'
    const cle = env.TOKEN ? 'clé OK' : 'clé manquante (secret TOKEN)'
    return reply(`ok cockpit-mailbox 2 · ${base} · ${cle}`)
  }
  if (!env.TOKEN || !env.DB) return reply('Worker incomplet : ajoute la variable TOKEN et la liaison D1 « DB ».', 500)
  if (url.pathname.startsWith('/telegram')) return handleTelegram(request, env, url, fetchImpl)
  if (!sameSecret(keyOf(request, url), env.TOKEN)) return reply('Clé refusée', 401)

  if (url.pathname.startsWith('/ai/')) return handleAi(request, env, url.pathname.replace(/\/$/, ''), fetchImpl)

  const m = url.pathname.match(/^\/box\/([a-z-]+)(\/ack)?\/?$/)
  if (!m || !BOXES.has(m[1])) return reply('Introuvable', 404)
  const box = m[1]
  const db = env.DB
  await ensureSchema(db)

  if (m[2]) {
    if (request.method !== 'POST') return reply('Méthode refusée', 405)
    const raw = url.searchParams.get('upto') ?? (await request.text())
    const upto = Number(String(raw).match(/\d+/)?.[0] ?? NaN)
    if (!Number.isFinite(upto)) return reply('upto manquant', 400)
    const r = await db.prepare('DELETE FROM entries WHERE box = ? AND seq <= ?').bind(box, upto).run()
    return reply(`ok ${r.meta?.changes ?? 0}`)
  }

  if (request.method === 'POST') {
    const body = (await request.text()).replace(/\r\n/g, '\n').trim()
    if (!body) return reply('Corps vide', 400)
    if (body.length > MAX_BODY) return reply('Trop long', 413)
    const cutoff = new Date(Date.now() - KEEP_DAYS * 864e5).toISOString()
    await db.prepare('DELETE FROM entries WHERE at < ?').bind(cutoff).run()
    if (url.searchParams.get('replace') === '1') await db.prepare('DELETE FROM entries WHERE box = ?').bind(box).run()
    const count = await db.prepare('SELECT COUNT(*) AS n FROM entries WHERE box = ?').bind(box).first()
    if ((count?.n ?? 0) >= MAX_PENDING) return reply('Casier plein : relève-le d’abord', 429)
    const r = await db.prepare('INSERT INTO entries (box, at, body) VALUES (?, ?, ?)').bind(box, new Date().toISOString(), body).run()
    return reply(`ok ${r.meta?.last_row_id ?? ''}`.trim())
  }

  if (request.method === 'GET') {
    const { results = [] } = await db.prepare('SELECT seq, at, body FROM entries WHERE box = ? ORDER BY seq').bind(box).all()
    const cursor = results.length ? results[results.length - 1].seq : 0
    if (url.searchParams.get('format') === 'json') {
      return reply(JSON.stringify({ cursor, entries: results.map((e) => ({ seq: e.seq, at: e.at, text: e.body })) }), 200, 'application/json; charset=utf-8')
    }
    return reply([...results.map((e) => e.body), `#cursor:${cursor}`].join('\n'))
  }

  return reply('Méthode refusée', 405)
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env)
    } catch (e) {
      return reply(`Erreur : ${e && e.message ? e.message : e}`, 500)
    }
  },
}
