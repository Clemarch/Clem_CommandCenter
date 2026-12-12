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
 *   GET  /ai/status                      « ok » si Claude est configuré (secret ANTHROPIC_KEY), compteurs et journal par fonction
 *   POST /ai/chat                        JSON { messages, json?, search?, tier?, engine?, feature? } → réponse de Claude
 *                                        (Haiku 5.5 par défaut, Sonnet 5.5 si tier « heavy » ou si Haiku échoue ; search : recherche web)
 *   POST /ai/transcribe                  corps = audio → { text } (Whisper de Groq, gratuit : le seul usage de Groq)
 *   POST /read                           (V0.25) JSON { url } → { url, kind, title, site, description, text } :
 *                                        lit une page web ou une publication Instagram pour Jarvis (sans IA, gratuit)
 *
 *   POST /capture                        (V0.10) feuille de partage « Vers Cockpit » : photos, captures d'écran,
 *                                        texte, e-mail, lien + une consigne (« note ça pour la Thaïlande »).
 *                                        Les images sont lues par Claude (Haiku 5.5) ; le tout est déposé
 *                                        dans to-cockpit sous la forme « Jarvis <consigne>\n---\n<contenu> ».
 *
 * Clé : en-tête « Authorization: Bearer <clé> » ou paramètre « ?key=<clé> ».
 * Réglages Cloudflare : variable secrète TOKEN, liaison D1 nommée DB ;
 * pour la dictée, variable secrète GROQ_KEY (clé gratuite sur console.groq.com, Whisper seulement).
 * V0.23 : variable secrète ANTHROPIC_KEY (payante à l'usage, console Anthropic) : Jarvis comprend avec Claude
 * (Haiku 5.5 par défaut, Sonnet 5.5 pour les demandes difficiles), lit les photos partagées et cherche sur le web.
 * Les clés restent ici, jamais dans l'app.
 * Depuis la V0.23, le Worker utilise le SDK Anthropic : déploie-le depuis GitHub (Workers Builds),
 * le copier-coller dans l'éditeur du tableau de bord ne suffit plus.
 *
 *   /push/key, /push/subscribe, /push/schedule, /push/test   (V0.23) notifications iPhone : voir push.js.
 *                                        Elles partent grâce au déclencheur planifié (crons dans wrangler.toml).
 *
 *   POST /share, POST /share/<id>/delete, GET /s/<id>   (V0.30) listes partagées en lecture seule : voir share.js.
 *                                        /s/<id> est le seul accès public (lien de 24 caractères aléatoires).
 *
 * V0.30 : secret facultatif SHORTCUT_TOKEN, une clé qui ne sait que déposer (/capture, POST /box/to-cockpit),
 * pour les raccourcis ; variable facultative ALLOWED_ORIGINS (autres domaines de l'app que github.io).
 */

import Anthropic from '@anthropic-ai/sdk'
import { handlePush, runDuePushes } from './push.js'
import { instagramCode, readPage, safeUrl } from './read.js'
import { asideEntry, classify, fetchNew, hostFor, mailEntry, parseMail } from './mail.js'
import { handleShare, servePublicShare } from './share.js'

const BOXES = new Set(['to-reminders', 'to-cockpit', 'widget', 'focus', 'to-calendar'])
const MAX_BODY = 64 * 1024
// Casier to-cockpit et /capture : un carnet de voyage ou un long PDF partagé peut dépasser 64 Ko
const MAX_BIG = 1024 * 1024
const MAX_PENDING = 500
const KEEP_DAYS = 30

// V0.30 : seule l'app (et le développement local) peut lire les réponses depuis un navigateur.
// Les raccourcis iOS et Scriptable n'envoient pas d'origine : ils ne sont pas concernés.
// Autre domaine (nom de domaine perso) : variable ALLOWED_ORIGINS, liste séparée par des virgules, « * » pour tout ouvrir.
const DEFAULT_ORIGINS = ['https://clemarch.github.io']
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/

export function allowedOrigin(origin, env = {}) {
  const extra = String(env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean)
  if (extra.includes('*')) return '*'
  if (!origin) return DEFAULT_ORIGINS[0]
  if ([...DEFAULT_ORIGINS, ...extra].includes(origin) || LOCAL_ORIGIN.test(origin)) return origin
  return 'null'
}

const CORS_BASE = {
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
  Vary: 'Origin',
}
/** En-têtes CORS par défaut ; handle remplace l'origine autorisée selon la requête, sur chaque réponse. */
const CORS = { ...CORS_BASE, 'Access-Control-Allow-Origin': DEFAULT_ORIGINS[0] }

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
const MAX_AUDIO = 20 * 1024 * 1024

async function countUsage(db, kind) {
  try {
    await db.prepare('CREATE TABLE IF NOT EXISTS ai_usage (day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, kind))').run()
    await db.prepare('INSERT INTO ai_usage (day, kind, n) VALUES (?, ?, 1) ON CONFLICT(day, kind) DO UPDATE SET n = n + 1').bind(new Date().toISOString().slice(0, 10), kind).run()
  } catch { /* le comptage ne doit jamais bloquer */ }
}

// ─── Claude (V0.23) ──────────────────────────────────────────────────────────
export const CLAUDE_SMART = 'claude-sonnet-5-5'
export const CLAUDE_FAST = 'claude-haiku-5-5'
const JSON_RULE = '\n\nRéponds uniquement avec un objet JSON valide, sans texte avant ni après, sans bloc de code.'

/** Prix Claude en dollars par million de jetons (entrée, sortie, lecture du cache), et la recherche web à l'unité. */
const PRICES = { [CLAUDE_SMART]: [2, 10, 0.1], [CLAUDE_FAST]: [0.1, 0.5, 0.01] }
const SEARCH_PRICE = 0.01

/** Dépense Claude du mois en cours (UTC), d'après les compteurs de jetons. */
export async function monthCost(db, now = new Date()) {
  const month = now.toISOString().slice(0, 7)
  const { results = [] } = await db.prepare('SELECT kind, SUM(n) AS n FROM ai_usage WHERE day >= ? GROUP BY kind').bind(`${month}-01`).all().catch(() => ({ results: [] }))
  let usd = 0
  for (const r of results) {
    const [k, model] = String(r.kind).split(':')
    if (k === 'web_search') usd += (r.n ?? 0) * SEARCH_PRICE
    const p = PRICES[model]
    if (!p) continue
    usd += ((r.n ?? 0) / 1e6) * (k === 'in' ? p[0] : k === 'out' ? p[1] : k === 'cache' ? p[2] : 0)
  }
  return usd
}

/**
 * V0.29 : plafond mensuel (secret facultatif AI_MONTHLY_CAP, en dollars, 10 par défaut).
 * Au-delà, Claude n'est plus appelé jusqu'au 1er du mois : Jarvis local, le tri des e-mails et la synchro continuent.
 */
let capCache = { at: 0, over: false }
async function overBudget(env) {
  if (Date.now() - capCache.at < 60_000) return capCache.over
  const cap = Number(env.AI_MONTHLY_CAP ?? 10)
  const over = cap > 0 && (await monthCost(env.DB)) >= cap
  capCache = { at: Date.now(), over }
  return over
}
export const resetBudgetCache = () => { capCache = { at: 0, over: false } }

async function addUsage(db, kind, n) {
  if (!n) return
  try {
    await db.prepare('CREATE TABLE IF NOT EXISTS ai_usage (day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, kind))').run()
    await db.prepare('INSERT INTO ai_usage (day, kind, n) VALUES (?, ?, ?) ON CONFLICT(day, kind) DO UPDATE SET n = n + excluded.n').bind(new Date().toISOString().slice(0, 10), kind, n).run()
  } catch { /* le comptage ne doit jamais bloquer */ }
}

/**
 * Modèle Claude pour cette demande (V0.23) : Haiku 5.5 par défaut, Sonnet 5.5 pour les demandes difficiles
 * (tier « heavy » : plusieurs actions, planning, synthèse, long contexte) ou si l'app le demande (engine « sonnet »).
 * null : clé Claude absente.
 */
export function claudeModelFor(env, input) {
  if (!env.ANTHROPIC_KEY) return null
  if (input?.engine === 'sonnet' || input?.engine === 'claude') return CLAUDE_SMART
  return input?.tier === 'heavy' ? CLAUDE_SMART : CLAUDE_FAST
}

/** Journal d'observation (V0.23) : un appel = une ligne (fonction, modèle, jetons, temps, passage à Sonnet), gardé 30 jours. */
async function logCall(db, row) {
  try {
    await db.prepare('CREATE TABLE IF NOT EXISTS ai_log (at TEXT NOT NULL, feature TEXT NOT NULL, model TEXT NOT NULL, tin INTEGER, tout INTEGER, tcache INTEGER, ms INTEGER, escalated INTEGER, ok INTEGER, searches INTEGER)').run()
    await db.prepare('INSERT INTO ai_log (at, feature, model, tin, tout, tcache, ms, escalated, ok, searches) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(new Date().toISOString(), row.feature, row.model, row.tin ?? 0, row.tout ?? 0, row.tcache ?? 0, row.ms ?? 0, row.escalated ? 1 : 0, row.ok ? 1 : 0, row.searches ?? 0).run()
    if (Math.random() < 0.05) await db.prepare('DELETE FROM ai_log WHERE at < ?').bind(new Date(Date.now() - 30 * 864e5).toISOString()).run()
  } catch { /* l'observation ne doit jamais bloquer */ }
}

/** Synthèse du journal par fonction et par modèle, sur 30 jours (Réglages › Jarvis). */
async function callStats(db) {
  try {
    const since = new Date(Date.now() - 30 * 864e5).toISOString()
    const { results = [] } = await db.prepare('SELECT feature, model, COUNT(*) AS n, SUM(tin) AS tin, SUM(tout) AS tout, SUM(tcache) AS tcache, AVG(ms) AS ms, SUM(escalated) AS esc, SUM(1 - ok) AS err, SUM(searches) AS searches FROM ai_log WHERE at >= ? GROUP BY feature, model ORDER BY n DESC').bind(since).all()
    return results.map((r) => ({ feature: r.feature, model: r.model, n: r.n, tin: r.tin ?? 0, tout: r.tout ?? 0, tcache: r.tcache ?? 0, ms: Math.round(r.ms ?? 0), esc: r.esc ?? 0, err: r.err ?? 0, searches: r.searches ?? 0 }))
  } catch { return [] }
}

/** Un appel à Claude : du texte (JSON quand json est demandé), et l'usage pour le journal. */
async function claudeCall(env, fetchImpl, { model, system, messages, maxTokens, effort, tools }) {
  if (await overBudget(env)) throw Object.assign(new Error('plafond mensuel atteint'), { status: 402 })
  const client = new Anthropic({ apiKey: env.ANTHROPIC_KEY, fetch: fetchImpl, maxRetries: 1, timeout: 60_000 })
  const params = {
    model,
    max_tokens: maxTokens,
    // Consigne fixe en premier : mise en cache, les appels suivants coûtent moins
    system: system ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] : undefined,
    messages,
    output_config: { effort },
    ...(tools ? { tools } : {}),
  }
  const usage = { tin: 0, tout: 0, tcache: 0, searches: 0 }
  let r
  // Recherche web : l'API peut rendre la main en cours de route (pause_turn), on relance jusqu'à 3 fois
  for (let i = 0; i < 4; i++) {
    // Sonnet 5.5 : en cas de refus par les filtres, l'API relance d'elle-même sur un modèle de secours (pas sur Haiku 5.5)
    r = model === CLAUDE_SMART
      ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : await client.messages.create(params)
    usage.tin += (r.usage?.input_tokens ?? 0) + (r.usage?.cache_creation_input_tokens ?? 0)
    usage.tcache += r.usage?.cache_read_input_tokens ?? 0
    usage.tout += r.usage?.output_tokens ?? 0
    usage.searches += r.usage?.server_tool_use?.web_search_requests ?? 0
    if (r.stop_reason !== 'pause_turn') break
    params.messages = [...params.messages, { role: 'assistant', content: r.content }]
  }
  await addUsage(env.DB, `in:${model}`, usage.tin)
  await addUsage(env.DB, `cache:${model}`, usage.tcache)
  await addUsage(env.DB, `out:${model}`, usage.tout)
  await addUsage(env.DB, 'web_search', usage.searches)
  if (r.stop_reason === 'refusal') throw Object.assign(new Error('refus'), { usage })
  return { text: r.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim(), usage }
}

const validJson = (t) => { try { JSON.parse(jsonOnly(t)); return true } catch { return false } }

/**
 * Haiku d'abord ; s'il échoue (erreur, refus, JSON illisible), Sonnet reprend la demande (« escalade »).
 * Chaque essai est journalisé.
 */
export async function claudeWithEscalation(env, fetchImpl, { model, feature, json, ...call }) {
  const t0 = Date.now()
  try {
    const out = await claudeCall(env, fetchImpl, { model, ...call })
    if (!json || validJson(out.text) || model === CLAUDE_SMART) {
      await logCall(env.DB, { feature, model, ...out.usage, ms: Date.now() - t0, ok: true })
      return { ...out, model }
    }
    await logCall(env.DB, { feature, model, ...out.usage, ms: Date.now() - t0, ok: false })
  } catch (e) {
    if (e?.status === 402) throw e
    await logCall(env.DB, { feature, model, ...(e?.usage ?? {}), ms: Date.now() - t0, ok: false })
    if (model === CLAUDE_SMART) throw e
  }
  const t1 = Date.now()
  const out = await claudeCall(env, fetchImpl, { model: CLAUDE_SMART, ...call, effort: call.effort === 'low' ? 'medium' : call.effort })
  await logCall(env.DB, { feature, model: CLAUDE_SMART, ...out.usage, ms: Date.now() - t1, escalated: true, ok: true })
  await countUsage(env.DB, 'escalade')
  return { ...out, model: CLAUDE_SMART }
}

/** Messages au format OpenAI (Groq) → system + messages au format Claude (premier tour : l'utilisateur). */
function toClaude(messages, json) {
  const system = messages.filter((m) => m.role === 'system').map((m) => String(m.content ?? '')).join('\n\n')
  const conv = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content ?? '') || '…' }))
  while (conv.length && conv[0].role !== 'user') conv.shift()
  if (!conv.length) conv.push({ role: 'user', content: '…' })
  // Pas de réponse pré-remplie : le dernier tour doit venir de l'utilisateur
  while (conv.length > 1 && conv[conv.length - 1].role === 'assistant') conv.pop()
  return { system: (system || 'Tu es Jarvis, l\'assistant personnel de l\'utilisateur. Réponds en français.') + (json ? JSON_RULE : ''), messages: conv }
}

/** Garde l'objet JSON d'une réponse (Claude peut l'entourer d'un mot ou d'un bloc de code). */
export function jsonOnly(text) {
  const t = String(text ?? '').replace(/^```(?:json)?\s*|\s*```$/g, '').trim()
  const a = t.indexOf('{'), b = t.lastIndexOf('}')
  return a >= 0 && b > a ? t.slice(a, b + 1) : t
}

/** Jarvis IA : Claude si la clé est là (V0.23), sinon Groq. Le Worker ne garde ni les phrases ni l'audio, seulement des compteurs par jour. */
async function handleAi(request, env, path, fetchImpl) {
  if (path === '/ai/status') {
    if (!env.ANTHROPIC_KEY) return reply('IA non configurée : ajoute le secret ANTHROPIC_KEY (console Anthropic)', 503)
    // Compteur d'usage (V0.17) : aujourd'hui, et les 30 derniers jours pour les Réglages
    const today = new Date().toISOString().slice(0, 10)
    const since = new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10)
    const { results = [] } = await env.DB.prepare('SELECT day, kind, n FROM ai_usage WHERE day >= ? ORDER BY day').bind(since).all().catch(() => ({ results: [] }))
    const todayRows = results.filter((r) => r.day === today)
    return reply(JSON.stringify({ ok: true, groq: Boolean(env.GROQ_KEY), claude: Boolean(env.ANTHROPIC_KEY), calls: await callStats(env.DB), today: Object.fromEntries(todayRows.map((r) => [r.kind, r.n])), days: results.map((r) => ({ day: r.day, kind: r.kind, n: r.n })) }), 200, 'application/json; charset=utf-8')
  }
  if (request.method !== 'POST') return reply('Méthode refusée', 405)
  if (path === '/ai/chat') {
    if (!env.ANTHROPIC_KEY) return reply('IA non configurée : ajoute le secret ANTHROPIC_KEY', 503)
    let input
    try { input = await request.json() } catch { return reply('JSON invalide', 400) }
    const messages = Array.isArray(input?.messages) ? input.messages.slice(0, 12) : null
    if (!messages || JSON.stringify(messages).length > 400000) return reply('Messages invalides', 400)
    const feature = String(input.feature || (input.search ? 'recherche' : 'autre')).replace(/[^\w-]/g, '').slice(0, 24) || 'autre'
    const wanted = Number.isInteger(input.maxTokens) ? Math.min(8000, Math.max(200, input.maxTokens)) : 1200
    const { system, messages: conv } = toClaude(messages, input.json === true)
    // Recherche web (« trouve-moi le site pour ça ») : outil de recherche de Claude, 3 recherches au plus
    const search = input.search === true
    try {
      const out = await claudeWithEscalation(env, fetchImpl, {
        model: claudeModelFor(env, input), feature, json: input.json === true && !search, system, messages: conv,
        maxTokens: Math.min(16000, wanted + 4000), effort: input.tier === 'heavy' ? 'medium' : 'low',
        ...(search ? { tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: 3 }] } : {}),
      })
      await countUsage(env.DB, search ? 'search' : out.model === CLAUDE_SMART ? 'sonnet' : 'haiku')
      return reply(JSON.stringify({ content: input.json && !search ? jsonOnly(out.text) : out.text, model: out.model }), 200, 'application/json; charset=utf-8')
    } catch (e) {
      await countUsage(env.DB, 'claude-erreur')
      const st = e && e.status
      return reply(`IA (Claude) : ${st === 402 ? `plafond mensuel de ${Number(env.AI_MONTHLY_CAP ?? 10)} $ atteint (il repart le 1er du mois ; secret AI_MONTHLY_CAP pour le changer)` : st === 429 ? 'trop de demandes, réessaie dans une minute' : st === 401 ? 'clé ANTHROPIC_KEY refusée' : st === 400 && /credit/i.test(String(e?.message)) ? 'crédit épuisé (console Anthropic)' : st ? `erreur ${st}` : 'indisponible'}`, st === 429 ? 429 : st === 402 ? 402 : 502)
    }
  }
  // V0.26 : capture d'écran ou photo jointe dans la discussion de Jarvis : retranscrite (Haiku), rien n'est gardé
  if (path === '/ai/read-image') {
    if (!env.ANTHROPIC_KEY) return reply('Lecture des images non configurée : ajoute le secret ANTHROPIC_KEY', 503)
    const buf = await request.arrayBuffer()
    if (!buf.byteLength) return reply('Image vide', 400)
    if (buf.byteLength > MAX_IMAGE) return reply('Image trop lourde', 413)
    const type = sniffImage(buf)
    if (!type || /heic/.test(type)) return reply('Format d’image non lu (JPEG, PNG, WebP ou GIF)', 415)
    const text = await readImages(env, [{ buf, type }], fetchImpl)
    if (/^\[1 image\(s\) non lue/.test(text)) return reply(text.replace(/^\[|\]$/g, ''), 502)
    return reply(JSON.stringify({ text }), 200, 'application/json; charset=utf-8')
  }
  // Dictée : Whisper (Groq, gratuit) reste le seul usage de Groq
  if (!env.GROQ_KEY) return reply('Dictée non configurée : ajoute le secret GROQ_KEY (Whisper, gratuit)', 503)
  const auth = { Authorization: `Bearer ${env.GROQ_KEY}` }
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


// ─── Capture partagée (V0.10) ───────────────────────────────────────────────
// Le raccourci « Vers Cockpit » envoie un formulaire : champ « consigne » (dictée ou tapée, peut être vide),
// champ « texte » (texte, lien, e-mail, texte d'un PDF) et des fichiers images. Les images sont
// retranscrites par un modèle vision (3 par appel), puis tout part dans to-cockpit. Le Cockpit
// décide quoi en faire (note dans un projet, tâches extraites…) à sa prochaine ouverture.
// Rien n'est gardé ici en dehors du texte déposé (effacé une fois relevé).

const VISION_BATCH = 3
const MAX_IMAGES = 9
const MAX_IMAGE = 8 * 1024 * 1024
const VISION_PROMPT = `Tu lis des photos ou des captures d'écran envoyées à une app personnelle de tâches et de notes.
Retranscris en français, fidèlement et sans rien inventer, toutes les informations utiles : textes, prix, tarifs, horaires, dates, adresses, numéros, noms, conditions.
Garde les tableaux et grilles tarifaires sous forme de tableau Markdown. Garde la langue d'origine des noms propres.
Capture d'écran (e-mail, SMS, appli, billet, réservation, suivi de colis, confirmation) : termine par une section « ## Repères » qui liste, une ligne chacun et seulement s'ils sont visibles : dates (avec l'année si elle apparaît, le jour de la semaine sinon), heures, lieux et adresses, horaires d'ouverture, références (n° de commande, de réservation, de suivi, code de retrait), montants, expéditeur, échéance ou date limite.
Si une image n'a pas de texte, décris-la en une ou deux phrases. Sépare les images par une ligne « --- image suivante --- ».
Commence par une ligne « # Titre » de 3 à 7 mots qui dit ce que c'est (ex. « # Tarifs ferry Koh Tao 2026 »), puis le contenu, sans introduction ni commentaire.`

function toBase64(buf) {
  const bytes = new Uint8Array(buf)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

const isImageType = (t) => /^image\//i.test(t || '')
function sniffImage(buf) {
  const b = new Uint8Array(buf.slice(0, 12))
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg'
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png'
  if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif'
  if (b[8] === 0x57 && b[9] === 0x45) return 'image/webp'
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'image/heic'
  return ''
}

/** Lit le formulaire, le JSON ou le texte brut envoyé par le raccourci. */
async function readCapture(request) {
  const type = request.headers.get('Content-Type') || ''
  const out = { consigne: '', texts: [], images: [], audios: [], pdfs: [], skipped: [] }
  const addFile = async (f) => {
    const buf = await f.arrayBuffer()
    if (!buf.byteLength) return
    // Un .m4a (mémo vocal) commence par « ftyp » comme un HEIC : son type ou son extension audio passent d'abord
    const audio = /^audio\/|^video\/mp4|m4a|opus|ogg/i.test(f.type || '') || /\.(m4a|mp3|wav|ogg|opus|aac|caf)$/i.test(f.name || '')
    const t = isImageType(f.type) ? f.type : audio ? null : sniffImage(buf)
    if (t) {
      if (/heic|heif/i.test(t)) out.skipped.push(`${f.name || 'image'} (HEIC : ajoute « Convertir l'image » en JPEG dans le raccourci)`)
      else if (buf.byteLength > MAX_IMAGE) out.skipped.push(`${f.name || 'image'} (trop lourde : ajoute « Redimensionner l'image »)`)
      else out.images.push({ type: t, buf })
    } else if (audio) {
      if (buf.byteLength > MAX_AUDIO) out.skipped.push(`${f.name || 'audio'} (trop long)`)
      else out.audios.push({ type: f.type || 'audio/mp4', buf, name: f.name || 'audio.m4a' })
    } else if (/pdf/i.test(f.type || '') || /\.pdf$/i.test(f.name || '') || new Uint8Array(buf.slice(0, 4)).every((b, i) => b === [0x25, 0x50, 0x44, 0x46][i])) {
      if (buf.byteLength > 20 * 1024 * 1024) out.skipped.push(`${f.name || 'PDF'} (trop lourd, 20 Mo au plus)`)
      else out.pdfs.push({ buf, name: f.name || 'document.pdf' })
    } else if (/^text\/|json|xml|html/i.test(f.type || '')) out.texts.push(new TextDecoder().decode(buf))
    else out.skipped.push(`${f.name || 'fichier'} (${f.type || 'format inconnu'})`)
  }
  if (/multipart\/form-data|application\/x-www-form-urlencoded/i.test(type)) {
    const form = await request.formData()
    for (const [k, v] of form.entries()) {
      if (typeof v === 'string') {
        if (/^(consigne|instruction|jarvis)$/i.test(k)) out.consigne = [out.consigne, v].filter(Boolean).join(' ')
        else if (v.trim()) out.texts.push(v)
      } else if (/^fichier$/i.test(k)) {
        // V0.29 : champ « fichier » = l'entrée brute du raccourci ; une image y est ignorée (elle arrive déjà convertie dans « image »)
        // (un .m4a commence comme un HEIC : le type ou l'extension audio passent d'abord)
        const audio = /^audio\/|^video\/mp4|m4a|opus|ogg/i.test(v.type || '') || /\.(m4a|mp3|wav|ogg|opus|aac|caf)$/i.test(v.name || '')
        if (audio || (!isImageType(v.type) && !sniffImage(await v.slice(0, 16).arrayBuffer()))) await addFile(v)
      } else await addFile(v)
    }
  } else if (/json/i.test(type)) {
    const j = await request.json().catch(() => null)
    if (!j || typeof j !== 'object') throw new Error('JSON invalide')
    out.consigne = String(j.consigne ?? '')
    for (const t of [].concat(j.texte ?? [], j.text ?? [])) if (typeof t === 'string' && t.trim()) out.texts.push(t)
    for (const img of [].concat(j.images ?? [])) {
      const m = String(img).match(/^(?:data:(image\/[\w.+-]+);base64,)?([A-Za-z0-9+/=\s]+)$/)
      if (!m) continue
      const bin = atob(m[2].replace(/\s/g, ''))
      const buf = Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer
      out.images.push({ type: m[1] || sniffImage(buf) || 'image/jpeg', buf })
    }
  } else if (isImageType(type)) {
    out.images.push({ type, buf: await request.arrayBuffer() })
  } else {
    const t = await request.text()
    if (t.trim()) out.texts.push(t)
  }
  return out
}

/** Retranscrit les images (Claude Haiku 5.5, 3 par appel ; Sonnet 5.5 reprend si Haiku échoue). */
async function readImages(env, images, fetchImpl) {
  const parts = []
  for (let i = 0; i < images.length; i += VISION_BATCH) {
    const batch = images.slice(i, i + VISION_BATCH)
    const content = [...batch.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.type, data: toBase64(im.buf) } })), { type: 'text', text: 'Retranscris ces images.' }]
    try {
      const out = await claudeWithEscalation(env, fetchImpl, { model: CLAUDE_FAST, feature: 'photo', system: VISION_PROMPT, messages: [{ role: 'user', content }], maxTokens: 4000, effort: 'low' })
      await countUsage(env.DB, 'vision')
      parts.push(out.text || `[${batch.length} image(s) sans contenu lisible]`)
    } catch (e) {
      parts.push(`[${batch.length} image(s) non lue(s) : erreur IA ${e && e.status ? e.status : ''}]`.replace(' ]', ']'))
    }
  }
  return parts.join('\n\n--- image suivante ---\n\n')
}

const WEB_PROMPT = `Tu décris une publication ou un Reel Instagram pour une app personnelle de notes. Lis l'adresse donnée (outil web_fetch) ; si elle est fermée, cherche-la sur le web (web_search : son adresse, son code).
Réponds en français, en 3 à 8 lignes, seulement avec ce que tu as vraiment lu : auteur (@compte), sujet, lieu et adresse, prix, horaires, idées ou conseils donnés. Si tu ne trouves rien de fiable, réponds exactement « RIEN ».`

/** Publication Instagram illisible depuis le Worker : Claude la lit ou la cherche avec ses outils web. */
async function webDescribe(env, url, fetchImpl) {
  const out = await claudeWithEscalation(env, fetchImpl, {
    model: CLAUDE_FAST, feature: 'lecture-web', system: WEB_PROMPT, maxTokens: 900, effort: 'low',
    messages: [{ role: 'user', content: `Publication : ${url}` }],
    tools: [{ type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 2 }, { type: 'web_search_20260318', name: 'web_search', max_uses: 2 }],
  })
  await countUsage(env.DB, 'lecture-web')
  const t = String(out.text || '').trim()
  return !t || /^«?\s*RIEN\b/i.test(t) ? '' : t.slice(0, 2000)
}

/** Transcrit un vocal partagé (mémo, vocal WhatsApp…) avec Whisper. */
async function readAudio(env, a, fetchImpl) {
  const form = new FormData()
  const ext = (a.name.match(/\.(\w+)$/)?.[1] || 'm4a').toLowerCase()
  form.append('file', new Blob([a.buf], { type: a.type }), `vocal.${ext === 'opus' ? 'ogg' : ext}`)
  form.append('model', 'whisper-large-v3-turbo')
  form.append('language', 'fr')
  form.append('response_format', 'json')
  const r = await fetchImpl(`${GROQ}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${env.GROQ_KEY}` }, body: form })
  await countUsage(env.DB, 'transcribe')
  if (!r.ok) return `[vocal non transcrit : erreur IA ${r.status}]`
  const j = await r.json()
  return `Vocal : ${String(j?.text ?? '').trim() || '(rien entendu)'}`
}

async function handleCapture(request, env, fetchImpl) {
  if (request.method !== 'POST') return reply('Méthode refusée', 405)
  let input
  try { input = await readCapture(request) } catch (e) { return reply(`Capture illisible : ${e && e.message ? e.message : e}`, 400) }
  const images = input.images.slice(0, MAX_IMAGES)
  if (input.images.length > MAX_IMAGES) input.skipped.push(`${input.images.length - MAX_IMAGES} image(s) en trop (${MAX_IMAGES} au plus)`)
  const parts = []
  let read = 0
  if (images.length) {
    if (!env.ANTHROPIC_KEY) parts.push(`[${images.length} image(s) reçue(s) mais non lue(s) : ajoute le secret ANTHROPIC_KEY pour l'analyse des photos]`)
    else { parts.push(await readImages(env, images, fetchImpl)); read = images.length }
  }
  // Les PDF ne sont pas lus par l'IA : ils se joignent à une note depuis le Cockpit (Capture › PDF)
  const pdfRead = 0
  for (const p of input.pdfs.slice(0, 3)) parts.push(`[PDF « ${p.name} » reçu mais pas lu : ajoute-le à une note depuis le Cockpit (Capture › PDF), ou partage son texte]`)
  for (const a of input.audios.slice(0, 3)) parts.push(env.GROQ_KEY ? await readAudio(env, a, fetchImpl) : '[vocal reçu mais non transcrit : ajoute le secret GROQ_KEY]')
  const heard = env.GROQ_KEY ? Math.min(3, input.audios.length) : 0
  const texts = input.texts.map((t) => t.replace(/\r\n/g, '\n').trim()).filter(Boolean)
  parts.push(...[...new Set(texts)])
  if (input.skipped.length) parts.push(`[ignoré : ${input.skipped.join(', ')}]`)
  const consigne = input.consigne.replace(/\s+/g, ' ').replace(/^\s*(?:ok |hey |dis )?jarvis\b[\s,:!.-]*/i, '').trim()
  const contenu = parts.join('\n\n').trim().replace(/\n-{3,}\n/g, '\n— — —\n').slice(0, MAX_BIG - 600)
  if (!contenu && !consigne) return reply('Rien à capturer : partage une image, un PDF, un texte ou dicte une consigne', 400)
  const body = contenu ? `Jarvis ${consigne}\n---\n${contenu}` : `Jarvis ${consigne}`
  const db = env.DB
  await ensureSchema(db)
  const count = await db.prepare('SELECT COUNT(*) AS n FROM entries WHERE box = ?').bind('to-cockpit').first()
  if ((count?.n ?? 0) >= MAX_PENDING) return reply('Casier plein : ouvre le Cockpit pour le relever', 429)
  await db.prepare('INSERT INTO entries (box, at, body) VALUES (?, ?, ?)').bind('to-cockpit', new Date().toISOString(), body).run()
  const what = [read ? `${read} image${read > 1 ? 's' : ''} lue${read > 1 ? 's' : ''}` : '', pdfRead ? `${pdfRead} PDF lu${pdfRead > 1 ? 's' : ''}` : '', heard ? `${heard} vocal${heard > 1 ? 'aux' : ''} transcrit${heard > 1 ? 's' : ''}` : '', texts.length ? 'texte reçu' : ''].filter(Boolean).join(' + ')
  const peek = contenu.replace(/\s+/g, ' ').slice(0, 90)
  return reply(`Envoyé au Cockpit ✓${what ? ` (${what})` : ''}${consigne ? `\nConsigne : ${consigne}` : ''}${peek ? `\n« ${peek}${contenu.length > 90 ? '…' : ''} »` : ''}`)
}

export async function handle(request, env, fetchImpl = fetch) {
  const res = await route(request, env, fetchImpl)
  const origin = allowedOrigin(request.headers.get('Origin'), env)
  try { res.headers.set('Access-Control-Allow-Origin', origin) } catch { /* en-têtes figés : on garde ceux d'origine */ }
  return res
}

async function route(request, env, fetchImpl) {
  const url = new URL(request.url)
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (url.pathname === '/health') {
    const base = env.DB ? 'base OK' : 'base D1 manquante (liaison DB)'
    const cle = env.TOKEN ? 'clé OK' : 'clé manquante (secret TOKEN)'
    const raccourci = env.SHORTCUT_TOKEN ? ' · clé raccourcis OK' : ''
    return reply(`ok cockpit-mailbox 2 · ${base} · ${cle}${raccourci}`)
  }
  // V0.30 : liste partagée en lecture seule, le seul accès public (lien impossible à deviner)
  const pub = url.pathname.match(/^\/s\/([^/]+)\/?$/)
  if (pub && request.method === 'GET') return servePublicShare(env, pub[1])
  if (!env.TOKEN || !env.DB) return reply('Worker incomplet : ajoute la variable TOKEN et la liaison D1 « DB ».', 500)
  const key = keyOf(request, url)
  const path = url.pathname.replace(/\/$/, '')
  // V0.30 : clé des raccourcis (secret SHORTCUT_TOKEN), révocable seule. Elle ne sait que déposer :
  // /capture et l'écriture dans le casier to-cockpit. Elle ne lit rien et n'appelle pas l'IA directement.
  if (env.SHORTCUT_TOKEN && sameSecret(key, env.SHORTCUT_TOKEN) && !sameSecret(key, env.TOKEN)) {
    if (path === '/capture') return handleCapture(request, env, fetchImpl)
    if (path === '/box/to-cockpit' && request.method === 'POST' && !url.searchParams.has('replace')) { /* dépôt simple : suite plus bas */ }
    else return reply('Clé des raccourcis : dépôt seulement', 403)
  } else if (!sameSecret(key, env.TOKEN)) return reply('Clé refusée', 401)

  if (path === '/capture') return handleCapture(request, env, fetchImpl)
  if (path === '/share' || path.startsWith('/share/')) return handleShare(request, env, path, reply)
  if (url.pathname.startsWith('/ai/')) return handleAi(request, env, url.pathname.replace(/\/$/, ''), fetchImpl)
  if (url.pathname.replace(/\/$/, '') === '/read') {
    if (request.method !== 'POST') return reply('Méthode refusée', 405)
    let input
    try { input = await request.json() } catch { return reply('JSON invalide', 400) }
    // V0.26 : Reel → audio transcrit (Whisper, gratuit) ; publication sans texte → image décrite (Haiku)
    const tools = {
      ...(env.GROQ_KEY && input?.media !== false ? { transcribe: async (buf, type) => (await readAudio(env, { buf, type, name: `reel.${type.includes('webm') ? 'webm' : 'mp4'}` }, fetchImpl)).replace(/^Vocal : /, '').replace(/^\(rien entendu\)$|^\[.*\]$/, '') } : {}),
      ...(env.ANTHROPIC_KEY && input?.media !== false ? { describe: async (buf, type) => (await readImages(env, [{ buf, type: sniffImage(buf) || type }], fetchImpl)).replace(/^\[.*\]$/, '') } : {}),
    }
    let r = await readPage(input?.url, fetchImpl, tools)
    // V0.26 : Instagram ferme souvent sa page aux serveurs. Publication illisible ou presque vide :
    // Claude (Haiku) la cherche et la lit avec ses outils web, au plus 2 recherches (environ 2 centimes)
    const u = safeUrl(input?.url)
    if (env.ANTHROPIC_KEY && input?.web !== false && u && instagramCode(u) && (r.error || String(r.text || '').length < 80)) {
      const found = await webDescribe(env, u.href, fetchImpl).catch(() => '')
      if (found) r = { url: u.href, kind: 'instagram', title: r.title || (/\/(?:reel|reels|tv)\//.test(u.pathname) ? 'Reel Instagram' : 'Publication Instagram'), site: 'Instagram', text: [r.text, `D'après le web : ${found}`].filter(Boolean).join('\n'), media: /\/(?:reel|reels|tv)\//.test(u.pathname) ? 'reel' : 'post', web: true }
    }
    if (r.error) return reply(r.error, r.status ?? 422)
    await countUsage(env.DB, 'lecture-lien')
    return reply(JSON.stringify(r), 200, 'application/json; charset=utf-8')
  }
  // V0.27 : état de la relève des e-mails (Réglages), et relève à la demande ; V0.29 : plusieurs boîtes, tes règles de tri
  const mailPath = url.pathname.replace(/\/$/, '')
  if (mailPath === '/mail/status') {
    const accounts = mailAccounts(env)
    if (!accounts.length) return reply(JSON.stringify({ configured: false }), 200, 'application/json; charset=utf-8')
    const boxes = []
    let read = 0, kept = 0, aside = 0, at = ''
    for (const acc of accounts) {
      const st = await mailState(env.DB, acc.key)
      read += st.read ?? 0; kept += st.kept ?? 0; aside += st.aside ?? 0
      if ((st.at ?? '') > at) at = st.at
      boxes.push({ box: acc.label, user: acc.user, ...(acc.host ? {} : { error: 'Serveur inconnu : ajoute le secret IMAP_HOST' + acc.suffix }), at: st.at, read: st.read ?? 0, kept: st.kept ?? 0, aside: st.aside ?? 0, ...(st.error ? { error: st.error } : {}) })
    }
    const error = boxes.find((x) => x.error)?.error
    return reply(JSON.stringify({ configured: true, at, read, kept, aside, boxes, ...(error ? { error } : {}) }), 200, 'application/json; charset=utf-8')
  }
  if (mailPath === '/mail/check') {
    if (request.method !== 'POST') return reply('Méthode refusée', 405)
    return reply(JSON.stringify(await pollMail(env)), 200, 'application/json; charset=utf-8')
  }
  if (mailPath === '/mail/rules') {
    if (request.method === 'POST') {
      let input
      try { input = await request.json() } catch { return reply('JSON invalide', 400) }
      const clean = (l) => (Array.isArray(l) ? l : []).map((x) => String(x || '').trim().slice(0, 120)).filter((x) => x.length >= 2).slice(0, 200)
      const rules = { important: clean(input.important), aside: clean(input.aside), ignore: clean(input.ignore) }
      await mailState(env.DB, 'rules')
      await saveMailState(env.DB, 'rules', rules)
      return reply(JSON.stringify(rules), 200, 'application/json; charset=utf-8')
    }
    const r = await mailState(env.DB, 'rules')
    return reply(JSON.stringify({ important: r.important ?? [], aside: r.aside ?? [], ignore: r.ignore ?? [] }), 200, 'application/json; charset=utf-8')
  }
  if (url.pathname.startsWith('/push/')) return handlePush(request, env, url.pathname.replace(/\/$/, ''), CORS, fetchImpl)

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
    if (body.length > (box === 'to-cockpit' || box === 'to-reminders' || box === 'to-calendar' ? MAX_BIG : MAX_BODY)) return reply('Trop long', 413)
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

// ─── E-mails (V0.27) : relève IMAP, tri local, dépôt dans to-cockpit ─────────

async function mailState(db, k = 'imap') {
  await db.prepare('CREATE TABLE IF NOT EXISTS mail_state (k TEXT PRIMARY KEY, v TEXT NOT NULL)').run()
  const row = await db.prepare('SELECT v FROM mail_state WHERE k = ?').bind(k).first()
  try { return row ? JSON.parse(row.v) : {} } catch { return {} }
}
const saveMailState = (db, k, st) => db.prepare('INSERT INTO mail_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, JSON.stringify(st)).run()

/** Les boîtes configurées (V0.29) : IMAP_USER/IMAP_PASS, puis _2, _3, _4. */
export function mailAccounts(env) {
  const out = []
  for (const suffix of ['', '_2', '_3', '_4']) {
    const user = env[`IMAP_USER${suffix}`], pass = env[`IMAP_PASS${suffix}`]
    if (!user || !pass) continue
    const known = hostFor(user)
    out.push({ suffix, key: `imap${suffix}`, user, pass, host: env[`IMAP_HOST${suffix}`] || known.host, port: Number(env[`IMAP_PORT${suffix}`]) || 993, label: known.label })
  }
  return out
}

async function pollAccount(env, acc, rules, connect, now) {
  const st = await mailState(env.DB, acc.key)
  if (!acc.host) return { box: acc.label, read: 0, kept: 0, aside: 0, error: `Serveur inconnu : ajoute le secret IMAP_HOST${acc.suffix}` }
  const open = () => connect({ hostname: acc.host, port: acc.port }, { secureTransport: 'on', allowHalfOpen: false })
  try {
    let got
    // iCloud : l'identifiant est le nom avant « @icloud.com » ; l'adresse complète si le serveur la préfère
    const icloud = /mail\.me\.com$/.test(acc.host) && acc.user.includes('@')
    try { got = await fetchNew(open(), { user: icloud ? acc.user.split('@')[0] : acc.user, pass: acc.pass }, st.imap, now) } catch (e) {
      if (!icloud || !/AUTH|LOGIN|NO /i.test(String(e?.message))) throw e
      got = await fetchNew(open(), { user: acc.user, pass: acc.pass }, st.imap, now)
    }
    let kept = 0, aside = 0
    for (const { uid, raw } of got.messages) {
      const m = parseMail(raw)
      const kind = classify(m, rules)
      if (kind === 'drop') continue
      const body = kind === 'jarvis' ? mailEntry(m, acc.label) : asideEntry(m, acc.label, `${acc.key}:${got.state.validity}:${uid}`)
      await env.DB.prepare('INSERT INTO entries (box, at, body) VALUES (?, ?, ?)').bind('to-cockpit', now.toISOString(), body).run()
      if (kind === 'jarvis') kept++
      else aside++
    }
    await saveMailState(env.DB, acc.key, { imap: got.state, at: now.toISOString(), read: (st.read ?? 0) + got.messages.length, kept: (st.kept ?? 0) + kept, aside: (st.aside ?? 0) + aside })
    if (got.messages.length) await countUsage(env.DB, 'mail', got.messages.length)
    return { box: acc.label, read: got.messages.length, kept, aside }
  } catch (e) {
    const error = String(e && e.message ? e.message : e).replaceAll(acc.pass, '•••').slice(0, 200)
    await saveMailState(env.DB, acc.key, { ...st, at: now.toISOString(), error })
    return { box: acc.label, read: 0, kept: 0, aside: 0, error }
  }
}

/** Relève chaque boîte : messages lus, gardés pour Jarvis, mis de côté, et l'erreur éventuelle (gardée pour les Réglages). */
export async function pollMail(env, connectImpl, now = new Date()) {
  const accounts = mailAccounts(env)
  if (!accounts.length) return { configured: false }
  await ensureSchema(env.DB)
  const rules = await mailState(env.DB, 'rules')
  const connect = connectImpl ?? (await import('cloudflare:sockets')).connect
  const boxes = []
  for (const acc of accounts) boxes.push(await pollAccount(env, acc, rules, connect, now))
  const sum = (k) => boxes.reduce((n, b) => n + b[k], 0)
  const error = boxes.find((b) => b.error)?.error
  return { configured: true, read: sum('read'), kept: sum('kept'), aside: sum('aside'), ...(accounts.length > 1 ? { boxes } : {}), ...(error ? { error } : {}) }
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env)
    } catch (e) {
      return reply(`Erreur : ${e && e.message ? e.message : e}`, 500)
    }
  },
  // V0.23 : toutes les 5 minutes, les notifications dues partent vers l'iPhone
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runDuePushes(env).catch(() => null))
    // V0.27 : les e-mails, tous les quarts d'heure
    if (new Date().getUTCMinutes() % 15 < 5) ctx.waitUntil(pollMail(env).catch(() => null))
  },
}
