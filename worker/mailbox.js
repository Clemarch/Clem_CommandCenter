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
 *                                        texte, e-mail, lien + une consigne (« note ça pour la Finlande »).
 *                                        Les images sont lues par Claude (Haiku 5.5) ; le tout est déposé
 *                                        dans to-cockpit sous la forme « Jarvis <consigne>\n---\n<contenu> ».
 *                                        V0.47 : un lien seul (Reel, publication, page) est lu sur place.
 *
 *                                        V0.71 : un fichier (PDF, Word, tableur, billet…) attend entier dans /inbound (inbound.js).
 *   /folder, /folder/<id>, /folder/in   (V0.74) le dossier « Cockpit » de Fichiers, tenu par le script : voir folder.js.
 *   /inbound, /inbound/<id>/<n>, /inbound/<id>/ack   (V0.71) ces fichiers, relevés par l'app : voir inbound.js.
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
 *   /work/file, /work/off, /work/log, /work/useful, /work/unmute   (V0.79) Jarvis app fermée : voir work.js.
 *   /mission/new, /revise, /start, /stop, /answer, /delete, /list   (V0.80) missions : voir mission.js.
 *
 *   POST /share, POST /share/<id>/delete, GET /s/<id>   (V0.30) listes partagées en lecture seule : voir share.js.
 *                                        /s/<id> est le seul accès public (lien de 24 caractères aléatoires).
 *
 *   /mail/status|check|list|read|act|sender|folders|rules|prefs|google/start|google/remove   (V0.31) centre e-mails ;
 *   /mail/older, /mail/unsubscribe (V0.32) lot plus ancien, désabonnement en un geste :
 *                                        index, actions dans la boîte, comptes Google (voir mailcenter.js).
 *   GET  /oauth/google/callback          (V0.31, public) retour de la connexion Google : un état à usage unique.
 *   GET  /f/<id> (public), POST /files/<id>/delete   (V0.31.2) billets liés aux événements : voir files.js.
 *   POST /backup, GET /backup, GET /backup/latest   (V0.31) copie des données, chaque jour depuis la V1.04 : voir backup.js.
 *
 * V0.30 : secret facultatif SHORTCUT_TOKEN, une clé qui ne sait que déposer (/capture, POST /box/to-cockpit),
 * pour les raccourcis ; variable facultative ALLOWED_ORIGINS (autres domaines de l'app que github.io).
 */

import { handleBackup } from './backup.js'
import Anthropic from '@anthropic-ai/sdk'
import { handlePush, runDuePushes } from './push.js'
import { instagramCode, readPage, safeUrl } from './read.js'
import { googleCallback, handleMail, keepSessions, pollMail } from './mailcenter.js'
import { handleShare, servePublicShare } from './share.js'
import { deleteFile, servePublicFile } from './files.js'
import { handleFolder } from './folder.js'
import { dropAhead, handleWork, prepareShares, runWork, takeAhead } from './work.js'
import { advance as advanceMission, handleMission, missionRunning } from './mission.js'
import { handleInbound, INBOUND_MAX, inboundImage, keepInbound } from './inbound.js'
import { handleEmbed } from './embed.js'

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

/** V0.75 : le délai de l'app est dépassé : on le dit, au lieu de continuer une réponse que personne n'attend plus. */
const tooLate = () => Object.assign(new Error('délai dépassé'), { status: 504 })
/** Sous ce reste de temps, passer la main à Sonnet ne servirait à rien. */
const ESCALATE_MIN = 12_000

/**
 * Un appel à Claude : du texte (JSON quand json est demandé), et l'usage pour le journal.
 * `until` (V0.75) : l'heure où l'app cessera d'attendre ; `onText` : reçoit la réponse au fil de l'écriture.
 */
async function claudeCall(env, fetchImpl, { model, system, messages, maxTokens, effort, tools, until, onText }) {
  if (await overBudget(env)) throw Object.assign(new Error('plafond mensuel atteint'), { status: 402 })
  const client = new Anthropic({ apiKey: env.ANTHROPIC_KEY, fetch: fetchImpl, maxRetries: 1, timeout: 60_000 })
  const params = {
    model,
    max_tokens: maxTokens,
    // Consigne fixe en premier : mise en cache, les appels suivants coûtent moins
    // V0.75 : le socle et les règles du sujet sont deux blocs : le socle reste en cache quel que soit le sujet
    system: system ? [system].flat().map((text) => ({ type: 'text', text, cache_control: { type: 'ephemeral' } })) : undefined,
    messages,
    output_config: { effort },
    ...(tools ? { tools } : {}),
  }
  const usage = { tin: 0, tout: 0, tcache: 0, searches: 0 }
  // V0.80 : les pages vraiment trouvées ou ouvertes : une mission ne garde pas d'autres sources
  const urls = new Set()
  let r
  // Recherche web : l'API peut rendre la main en cours de route (pause_turn), on relance jusqu'à 3 fois
  for (let i = 0; i < 4; i++) {
    // Sonnet 5.5 : en cas de refus par les filtres, l'API relance d'elle-même sur un modèle de secours (pas sur Haiku 5.5)
    const [api, body] = model === CLAUDE_SMART
      ? [client.beta.messages, { ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }]
      : [client.messages, params]
    const left = until ? until - Date.now() : undefined
    if (left !== undefined && left < 1000) throw Object.assign(tooLate(), { usage })
    const opts = left === undefined ? undefined : { timeout: left, maxRetries: left > 20_000 ? 1 : 0, signal: AbortSignal.timeout(left) }
    try {
      if (onText) {
        const stream = api.stream(body, opts)
        stream.on('text', (d) => onText(d))
        r = await stream.finalMessage()
      } else r = await api.create(body, opts)
    } catch (e) {
      if (until && Date.now() >= until - 100) throw Object.assign(tooLate(), { usage })
      throw e
    }
    usage.tin += (r.usage?.input_tokens ?? 0) + (r.usage?.cache_creation_input_tokens ?? 0)
    usage.tcache += r.usage?.cache_read_input_tokens ?? 0
    usage.tout += r.usage?.output_tokens ?? 0
    usage.searches += r.usage?.server_tool_use?.web_search_requests ?? 0
    for (const b of r.content) {
      if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) for (const x of b.content) if (x.url) urls.add(x.url)
      if (b.type === 'web_fetch_tool_result' && b.content?.url) urls.add(b.content.url)
    }
    if (r.stop_reason !== 'pause_turn') break
    if (r.container?.id) params.container = r.container.id
    params.messages = [...params.messages, { role: 'assistant', content: r.content }]
  }
  await addUsage(env.DB, `in:${model}`, usage.tin)
  await addUsage(env.DB, `cache:${model}`, usage.tcache)
  await addUsage(env.DB, `out:${model}`, usage.tout)
  await addUsage(env.DB, 'web_search', usage.searches)
  if (r.stop_reason === 'refusal') throw Object.assign(new Error('refus'), { usage })
  return { text: r.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim(), usage, urls: [...urls] }
}

const validJson = (t) => { try { JSON.parse(jsonOnly(t)); return true } catch { return false } }

/**
 * Haiku d'abord ; s'il échoue (erreur, refus, JSON illisible), Sonnet reprend la demande (« escalade »).
 * Chaque essai est journalisé.
 */
export async function claudeWithEscalation(env, fetchImpl, { model, feature, json, until, onRestart, ...call }) {
  const t0 = Date.now()
  // Haiku ne prend jamais tout le délai : il en reste assez à Sonnet pour reprendre s'il traîne ou échoue
  const first = until && model !== CLAUDE_SMART ? t0 + Math.round((until - t0) * 0.55) : until
  try {
    const out = await claudeCall(env, fetchImpl, { model, until: first, ...call })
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
  if (until && until - t1 < ESCALATE_MIN) throw tooLate()
  onRestart?.()
  const out = await claudeCall(env, fetchImpl, { model: CLAUDE_SMART, until, ...call, effort: call.effort === 'low' ? 'medium' : call.effort })
  await logCall(env.DB, { feature, model: CLAUDE_SMART, ...out.usage, ms: Date.now() - t1, escalated: true, ok: true })
  await countUsage(env.DB, 'escalade')
  return { ...out, model: CLAUDE_SMART }
}

/** Messages au format OpenAI (Groq) → system + messages au format Claude (premier tour : l'utilisateur). */
const IMAGE_MAX = 3
/** V0.76 : les images jointes à la demande, au format de Claude ; tout le reste est ignoré. */
const imageBlocks = (images) => (Array.isArray(images) ? images : []).slice(0, IMAGE_MAX)
  .filter((im) => /^image\/(?:jpeg|png|webp|gif)$/.test(im?.type) && typeof im.data === 'string' && im.data.length < 2_500_000 && /^[A-Za-z0-9+/]+={0,2}$/.test(im.data.slice(-64)))
  .map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.type, data: im.data } }))

function toClaude(messages, json, images) {
  const [main, ...rules] = messages.filter((m) => m.role === 'system').map((m) => String(m.content ?? '')).filter(Boolean)
  const conv = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content ?? '') || '…' }))
  while (conv.length && conv[0].role !== 'user') conv.shift()
  if (!conv.length) conv.push({ role: 'user', content: '…' })
  // Pas de réponse pré-remplie : le dernier tour doit venir de l'utilisateur
  while (conv.length > 1 && conv[conv.length - 1].role === 'assistant') conv.pop()
  const shown = imageBlocks(images)
  if (shown.length) { const last = conv[conv.length - 1]; last.content = [...shown, { type: 'text', text: last.content }] }
  // Une consigne, puis au plus un bloc de règles : l'API n'accepte que 4 repères de cache
  return { system: [(main || 'Tu es Jarvis, l\'assistant personnel de l\'utilisateur. Réponds en français.') + (json ? JSON_RULE : ''), ...(rules.length ? [rules.join('\n\n')] : [])], messages: conv }
}

/** Garde l'objet JSON d'une réponse (Claude peut l'entourer d'un mot ou d'un bloc de code). */
export function jsonOnly(text) {
  const t = String(text ?? '').replace(/^```(?:json)?\s*|\s*```$/g, '').trim()
  const a = t.indexOf('{'), b = t.lastIndexOf('}')
  return a >= 0 && b > a ? t.slice(a, b + 1) : t
}

/**
 * V0.75 : la réponse au fil de l'écriture, une ligne JSON par morceau : {t} du texte, {restart} on recommence
 * (Sonnet reprend), {content, model} la réponse finale, ou {error, status}.
 */
function streamed(ask, failure) {
  const enc = new TextEncoder()
  const body = new ReadableStream({
    async start(ctrl) {
      let open = true
      const send = (o) => { if (open) try { ctrl.enqueue(enc.encode(`${JSON.stringify(o)}\n`)) } catch { open = false } }
      send({ t: '' })
      try { send(await ask({ onText: (t) => send({ t }), onRestart: () => send({ restart: true }) })) } catch (e) {
        const [error, status] = await failure(e)
        send({ error, status })
      }
      try { ctrl.close() } catch { /* l'app est partie */ }
    },
  })
  return new Response(body, { status: 200, headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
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
    return reply(JSON.stringify({ ok: true, groq: Boolean(env.GROQ_KEY), claude: Boolean(env.ANTHROPIC_KEY), calls: await callStats(env.DB), month: { usd: Math.round((await monthCost(env.DB)) * 1000) / 1000, cap: Number(env.AI_MONTHLY_CAP ?? 10) }, today: Object.fromEntries(todayRows.map((r) => [r.kind, r.n])), days: results.map((r) => ({ day: r.day, kind: r.kind, n: r.n })) }), 200, 'application/json; charset=utf-8')
  }
  if (request.method !== 'POST') return reply('Méthode refusée', 405)
  if (path === '/ai/embed') return handleEmbed(request, env, reply)
  if (path === '/ai/chat') {
    if (!env.ANTHROPIC_KEY) return reply('IA non configurée : ajoute le secret ANTHROPIC_KEY', 503)
    let input
    try { input = await request.json() } catch { return reply('JSON invalide', 400) }
    const messages = Array.isArray(input?.messages) ? input.messages.slice(0, 12) : null
    if (!messages || JSON.stringify(messages).length > 400000) return reply('Messages invalides', 400)
    const feature = String(input.feature || (input.search ? 'recherche' : 'autre')).replace(/[^\w-]/g, '').slice(0, 24) || 'autre'
    const wanted = Number.isInteger(input.maxTokens) ? Math.min(8000, Math.max(200, input.maxTokens)) : 1200
    const { system, messages: conv } = toClaude(messages, input.json === true, input.images)
    // Recherche web (« trouve-moi le site pour ça ») : outil de recherche de Claude, 3 recherches au plus
    const search = input.search === true
    // V0.75 : l'app dit combien de temps elle attend ; le serveur s'arrête juste avant, et le dit
    const until = Number.isFinite(input.deadline) ? Date.now() + Math.min(150_000, Math.max(5_000, input.deadline)) : undefined
    const ask = async (live = {}) => {
      const out = await claudeWithEscalation(env, fetchImpl, {
        until, ...live, model: claudeModelFor(env, input), feature: input.bench === true ? 'banc' : feature, json: input.json === true && !search, system, messages: conv,
        maxTokens: Math.min(16000, wanted + 4000), // V0.56 : comprendre une phrase ou une question demande un peu de réflexion ; le tri et les résumés restent au plus léger
        effort: input.tier === 'heavy' || feature === 'commande' || feature === 'question' ? 'medium' : 'low',
        ...(search ? { tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: input.maxSearch === 1 ? 1 : 3 }] } : {}),
      })
      await countUsage(env.DB, search ? 'search' : out.model === CLAUDE_SMART ? 'sonnet' : 'haiku')
      return { content: input.json && !search ? jsonOnly(out.text) : out.text, model: out.model }
    }
    const failure = async (e) => {
      await countUsage(env.DB, 'claude-erreur')
      const st = e && e.status
      if (st === 504) return ['IA (Claude) : réponse trop lente', 504]
      return [`IA (Claude) : ${st === 402 ? `plafond mensuel de ${Number(env.AI_MONTHLY_CAP ?? 10)} $ atteint (il repart le 1er du mois ; secret AI_MONTHLY_CAP pour le changer)` : st === 429 ? 'trop de demandes, réessaie dans une minute' : st === 401 ? 'clé ANTHROPIC_KEY refusée' : st === 400 && /credit/i.test(String(e?.message)) ? 'crédit épuisé (console Anthropic)' : st ? `erreur ${st}` : 'indisponible'}`, st === 429 ? 429 : st === 402 ? 402 : 502]
    }
    if (input.stream === true) return streamed(ask, failure)
    try { return reply(JSON.stringify(await ask()), 200, 'application/json; charset=utf-8') } catch (e) { return reply(...(await failure(e))) }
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
Une page qui demande seulement d'ouvrir une appli ou de se connecter (« Voir cette publication dans l'appli », « Se connecter », « S'inscrire ») ne contient rien d'utile : pour cette image, écris seulement « MUR ».
Fil de discussion (WhatsApp, SMS, Messenger…) : une ligne par message, « Moi : » pour les bulles de droite, sinon le prénom ou « Lui/Elle : », et l'heure si elle est visible.
Termine chaque image par une ligne « Image : » d'une phrase qui dit ce qu'on voit et que le texte ne dit pas (type d'image, lieu, objet, plat, produit, marque, ambiance). Sépare les images par une ligne « --- image suivante --- ».
Commence par une ligne « # Titre » de 3 à 7 mots qui dit ce que c'est (ex. « # Tarifs ferry Cap Uto 2026 »), puis le contenu, sans introduction ni commentaire.`

function toBase64(buf) {
  const bytes = new Uint8Array(buf)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** Formats qui sont des documents, même sans type annoncé. Un texte ou un lien partagés n'en sont pas. */
const DOC_NAME = /\.(?:pdf|docx?|xlsx?|pptx?|od[tsp]|pages|numbers|key|rtf|csv|tsv|md|ics|eml|pkpass|epub|gpx|kml|zip)$/i
const DOC_TYPE = /pdf|msword|ms-excel|ms-powerpoint|officedocument|opendocument|rtf|text\/(?:csv|calendar|markdown)|message\/rfc822|pkpass|epub|gpx|kml|\/zip/i
/** Ce que Raccourcis fabrique d'un lien ou d'une page : rien à garder. */
const NOT_DOC = /\.(?:webloc|url|webarchive|html?|txt|json|xml)$/i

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
  const out = { consigne: '', texts: [], images: [], audios: [], docs: [], skipped: [], rawImages: [] }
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
    } else {
      const pdf = new Uint8Array(buf.slice(0, 4)).every((b, i) => b === [0x25, 0x50, 0x44, 0x46][i])
      const known = pdf || DOC_NAME.test(f.name || '') || DOC_TYPE.test(f.type || '')
      if (!known && /^text\/|json|xml|html/i.test(f.type || '')) out.texts.push(new TextDecoder().decode(buf))
      else if (!known && (NOT_DOC.test(f.name || '') || !/\.\w{2,8}$/.test(f.name || ''))) out.skipped.push(`${f.name || 'fichier'} (${f.type || 'format inconnu'})`)
      else if (buf.byteLength > INBOUND_MAX) out.skipped.push(`${f.name || 'fichier'} (trop lourd, 30 Mo au plus)`)
      // V0.71 : tout autre format est gardé tel quel : c'est l'app qui dira ce qu'elle sait en lire
      else out.docs.push({ buf, name: pdf && !/\.pdf$/i.test(f.name || '') ? `${f.name || 'document'}.pdf` : f.name || 'document', type: pdf ? 'application/pdf' : f.type || 'application/octet-stream' })
    }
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
        else out.rawImages.push(v)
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
  } else if (DOC_TYPE.test(type)) {
    await addFile(new File([await request.arrayBuffer()], '', { type: type.split(';')[0] }))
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

const WEB_PROMPT = `Tu décris une publication ou une vidéo (Instagram, TikTok, YouTube) pour une app personnelle de notes. Lis l'adresse donnée (outil web_fetch) ; si elle est fermée, cherche-la sur le web (web_search : son adresse, son code).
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

/**
 * Lit un lien comme /read : page web, ou publication Instagram (légende, Reel écouté, image décrite) ;
 * Instagram fermé au serveur : Claude la cherche sur le web. `opts.media === false` : sans audio ni image,
 * `opts.cover === false` : sans décrire l'image de couverture (une capture d'écran la remplace),
 * `opts.web === false` : sans recherche web.
 */
async function readFull(env, raw, fetchImpl, opts = {}) {
  const describeAll = async (list) => (await readImages(env, list.map((im) => ({ buf: im.buf, type: sniffImage(im.buf) || im.type })), fetchImpl)).replace(/^\[.*\]$/gm, '').trim()
  // V0.26 : Reel → audio transcrit (Whisper, gratuit) ; publication sans texte → image décrite (Haiku)
  const tools = {
    ...(env.GROQ_KEY && opts.media !== false ? { transcribe: async (buf, type) => (await readAudio(env, { buf, type, name: `reel.${type.includes('webm') ? 'webm' : 'mp4'}` }, fetchImpl)).replace(/^Vocal : /, '').replace(/^\(rien entendu\)$|^\[.*\]$/, '') } : {}),
    ...(env.ANTHROPIC_KEY && opts.media !== false && opts.cover !== false ? { describe: (buf, type) => describeAll([{ buf, type }]) } : {}),
    // V0.76 : une publication à faire défiler : toutes ses images, même quand une capture en montre déjà une
    ...(env.ANTHROPIC_KEY && opts.media !== false ? { describeAll } : {}),
  }
  let r = await readPage(raw, fetchImpl, tools)
  // V0.26 : Instagram ferme souvent sa page aux serveurs. Publication illisible ou presque vide :
  // Claude (Haiku) la cherche et la lit avec ses outils web, au plus 2 recherches (environ 2 centimes)
  const u = safeUrl(raw)
  if (env.ANTHROPIC_KEY && opts.web !== false && u && instagramCode(u) && (r.error || String(r.text || '').length < 80)) {
    const found = await webDescribe(env, u.href, fetchImpl).catch(() => '')
    if (found) r = { url: u.href, kind: 'instagram', title: r.title || (/\/(?:reel|reels|tv)\//.test(u.pathname) ? 'Reel Instagram' : 'Publication Instagram'), site: 'Instagram', text: [r.text, `D'après le web : ${found}`].filter(Boolean).join('\n'), media: /\/(?:reel|reels|tv)\//.test(u.pathname) ? 'reel' : 'post', web: true }
  }
  // V0.76 : pareil pour une vidéo que YouTube ou TikTok refuse de montrer au serveur
  if (env.ANTHROPIC_KEY && opts.web !== false && u && r.error && (r.source === 'youtube' || r.source === 'tiktok')) {
    const found = await webDescribe(env, u.href, fetchImpl).catch(() => '')
    if (found) r = { url: u.href, kind: r.source, title: r.source === 'youtube' ? 'Vidéo YouTube' : 'Vidéo TikTok', site: r.source === 'youtube' ? 'YouTube' : 'TikTok', text: `D'après le web : ${found}`, media: 'video', web: true }
  }
  // V0.55 : un récap des infos importantes (pas la légende recopiée) : c'est lui qui fait la note
  if (env.ANTHROPIC_KEY && opts.recap !== false && !r.error && RECAPPED.has(r.kind)) {
    const recap = await recapPost(env, r, fetchImpl).catch(() => '')
    if (recap) r = { ...r, recap }
  }
  return r
}

// Même consigne que src/domain/notes/recap.ts (RECAP_SYSTEM) : garder les deux en phase
const RECAP_PROMPT = `Tu fais le récap d'une publication ou d'une vidéo (Instagram, TikTok, YouTube) pour une app personnelle de notes.
On te donne ce qui a été lu : titre, légende, transcription de l'audio, description de l'image.
Écris en français, court, sans rien inventer, en Markdown, dans cet ordre :
# Titre en 2 à 5 mots-clés, 45 signes au plus, jamais une phrase : le nom précis de la chose d'abord (ex. « Chat en 5 traits », « Réglages Safari iOS 27.3 », « Poterie Tejeda ») ; jamais « Reel de @compte »
En bref : une seule phrase qui dit de quoi il s'agit.
## À retenir
2 à 6 puces « - » : seulement l'utile (idées, conseils, chiffres, noms).
## Étapes
(seulement pour un tutoriel, une méthode ou une recette) étapes numérotées « 1. », une ligne chacune.
## Pratique
(seulement si c'est donné) lieu et adresse, prix, horaires, lien ou appli à utiliser.
Les appels de l'auteur (s'abonner, commenter un mot, liker, « lien en bio », DM) : une seule ligne en fin, « Appel de l'auteur : commenter SAFARI pour recevoir le pas-à-pas en DM. », ou rien s'ils n'apportent rien.
Pas de recopie de la légende ou de la transcription, pas de hashtags, pas d'emojis, pas de likes. Si le contenu ne dit rien d'utile, réponds exactement « RIEN ».`

/** Les sources dont on garde l'essentiel plutôt que le texte entier. */
const RECAPPED = new Set(['instagram', 'youtube', 'tiktok'])

/** V0.55 : récap court d'une publication lue (Haiku, environ 0,1 centime). '' si rien d'utile. */
async function recapPost(env, page, fetchImpl) {
  const text = String(page.text || '').trim()
  if (text.length < 60) return ''
  const out = await claudeWithEscalation(env, fetchImpl, {
    model: CLAUDE_FAST, feature: 'recap', system: RECAP_PROMPT, maxTokens: 900, effort: 'low',
    messages: [{ role: 'user', content: [page.title ? `Titre : ${page.title}` : '', page.description ? `Auteur : ${page.description}` : '', text].filter(Boolean).join('\n').slice(0, 6000) }],
  })
  await countUsage(env.DB, 'recap')
  const t = String(out.text || '').trim()
  return !t || /^«?\s*RIEN\b/i.test(t) ? '' : t.slice(0, 1500)
}

/** V0.47 : un lien partagé seul (un Reel, une page) : le premier lien, si le reste tient en quelques mots. */
export function loneLink(texts) {
  const all = texts.join('\n').trim()
  const links = all.match(/https?:\/\/[^\s<>"'«»]+/gi) ?? []
  const unique = [...new Set(links.map((l) => l.replace(/[),.;:!?»]+$/, '')))]
  if (unique.length !== 1) return null
  const rest = all.split(/https?:\/\/[^\s<>"'«»]+/i).join(' ').trim()
  return rest.split(/\s+/).filter(Boolean).length <= 12 ? unique[0] : null
}

/** Retranscription d'un mur de connexion (Instagram, page web fermée) : rien d'utile à garder. */
export function isLoginWall(t) {
  const s = String(t || '').trim()
  if (/^(?:#[^\n]*\n+)?\s*«?\s*MUR\s*»?\.?$/.test(s)) return true
  return s.length < 700 && /voir cette publication dans l.appli|utilisez l.appli pour voir|see this post in the app|use the app to see|ouvrir instagram|open instagram|connectez-vous à instagram|log in to (?:see|continue)/i.test(s)
}

/** Même nom que dans src/domain/jarvis/link.ts (pageKind) : l'app reconnaît un lien déjà lu à cette première ligne. */
const pageKind = (p) => (p.kind === 'instagram' ? (p.media === 'reel' ? 'Reel Instagram' : 'Publication Instagram')
  : p.kind === 'maps' ? 'Lieu sur la carte' : p.kind === 'youtube' ? 'Vidéo YouTube' : p.kind === 'tiktok' ? (p.media === 'post' ? 'Diaporama TikTok' : 'Vidéo TikTok') : 'Page web')

/** La page lue, comme le Cockpit la met en forme (pageAsContent). */
function pageContent(p) {
  return [`[${pageKind(p)} : ${p.url}]`, p.title ? `Titre : ${p.title}` : '', p.site ? `Site : ${p.site}` : '', p.recap ? `Récap :\n${p.recap}\nFin du récap.` : '', p.description && !String(p.text).includes(String(p.description).slice(0, 60)) ? `Description : ${p.description}` : '', p.text].filter(Boolean).join('\n')
}

/**
 * V0.48.1 : « IMG_4827 », « IMG_4827.HEIC », « FullSizeRender.jpg » : le nom d'une photo, pas son contenu.
 * « Obtenir le texte de l'entrée » sur une photo ne donne que son nom.
 */
export function isPhotoName(t) {
  const lines = String(t || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  return lines.length > 0 && lines.every((l) => /^(?:IMG|IMG_E|DSC[A-Z]?|PXL|MVIMG)_?\d[\d_]*(?:\.\w{3,4})?$|^FullSizeRender(?:\.\w{3,4})?$|^[\w\-. ]{1,60}\.(?:jpe?g|heic|heif|png|webp|gif|dng)$/i.test(l))
}

async function handleCapture(request, env, fetchImpl) {
  if (request.method !== 'POST') return reply('Méthode refusée', 405)
  let input
  try { input = await readCapture(request) } catch (e) { return reply(`Capture illisible : ${e && e.message ? e.message : e}`, 400) }
  // V0.48.1 : champ « image » vide mais photo dans « fichier » (entrée brute) : une photo JPEG/PNG y est prise
  let heicOnly = false
  if (!input.images.length && input.rawImages.length) {
    for (const f of input.rawImages) {
      const buf = await f.arrayBuffer()
      const t = isImageType(f.type) ? f.type : sniffImage(buf)
      if (!t || /heic|heif/i.test(t)) heicOnly = true
      else if (buf.byteLength <= MAX_IMAGE) input.images.push({ type: t, buf })
    }
    if (input.images.length) heicOnly = false
  }
  // Le nom d'une photo n'apprend rien à l'IA : retiré du texte ; s'il ne reste rien de la photo, la capture est refusée
  const names = input.texts.filter(isPhotoName)
  input.texts = input.texts.filter((t) => !isPhotoName(t))
  if (!input.images.length && !input.audios.length && !input.docs.length && !input.texts.some((t) => t.trim()) && (names.length || heicOnly)) {
    const what = names.length ? `seul son nom (${names.join(', ').replace(/\s+/g, ' ').slice(0, 60)}) est arrivé` : 'elle est arrivée en HEIC, illisible'
    return reply(`Photo non reçue : ${what}. Rien n'a été envoyé au Cockpit. Dans le raccourci, le champ Fichier « image » du formulaire doit valoir l'image convertie en JPEG (« Si le résultat »). Voir docs/CAPTURER_PARTOUT.md §1.`, 422)
  }
  // V0.71 : « Obtenir les images » tire aussi une image de chaque page d'un PDF. Le fichier est là : rien à faire lire à l'IA
  if (input.docs.length && !input.rawImages.length) input.images = []
  const images = input.images.slice(0, MAX_IMAGES)
  if (input.images.length > MAX_IMAGES) input.skipped.push(`${input.images.length - MAX_IMAGES} image(s) en trop (${MAX_IMAGES} au plus)`)
  const texts = input.texts.map((t) => t.replace(/\r\n/g, '\n').trim()).filter(Boolean)
  // V0.47 : un lien seul (Reel, publication, page) est lu tout de suite : le Cockpit reçoit son contenu,
  // et la notification du raccourci dit ce qui a été compris.
  // V0.48 : aussi avec une capture d'écran (« Écran → Cockpit » sur un Reel, lien copié avant) : la capture
  // montre l'instant vu, le lien apporte la légende et l'audio ; la couverture n'est alors pas décrite.
  const link = !input.audios.length && !input.docs.length ? loneLink(texts) : null
  const linkUrl = link ? safeUrl(link) : null
  const igLink = !!(linkUrl && instagramCode(linkUrl))
  const parts = []
  let read = 0
  let wall = 0
  if (images.length) {
    if (!env.ANTHROPIC_KEY) parts.push(`[${images.length} image(s) reçue(s) mais non lue(s) : ajoute le secret ANTHROPIC_KEY pour l'analyse des photos]`)
    else {
      // V0.48.3 : une publication Instagram partagée depuis l'appli arrive avec une image : l'aperçu de la page web
      // que « Obtenir les images » tire du lien, c'est-à-dire le mur « Voir cette publication dans l'appli ».
      // Ce mur n'apporte rien : il n'est pas gardé, et la publication est lue par son lien.
      const seen = (await readImages(env, images, fetchImpl)).split(/\n*--- image suivante ---\n*/)
      const kept = igLink ? seen.filter((t) => !isLoginWall(t)) : seen
      wall = seen.length - kept.length
      read = Math.max(0, images.length - wall)
      if (kept.length) parts.push(kept.join('\n\n--- image suivante ---\n\n'))
    }
  }
  for (const a of input.audios.slice(0, 3)) parts.push(env.GROQ_KEY ? await readAudio(env, a, fetchImpl) : '[vocal reçu mais non transcrit : ajoute le secret GROQ_KEY]')
  const heard = env.GROQ_KEY ? Math.min(3, input.audios.length) : 0
  let page = null
  if (link) {
    // La couverture est décrite seulement s'il ne reste aucune vraie capture
    const shot = images.length && !(wall && !read)
    try { page = await readFull(env, link, fetchImpl, shot ? { cover: false } : {}) } catch { page = null }
    if (page && !page.error) { await countUsage(env.DB, 'lecture-lien'); parts.push(pageContent(page)) } else page = null
  }
  const consigne = input.consigne.replace(/\s+/g, ' ').replace(/^\s*(?:ok |hey |dis )?jarvis\b[\s,:!.-]*/i, '').trim()
  // V0.71 : un fichier attend entier, avec son texte (extrait par le raccourci) et ta consigne ; l'app le range dans
  // Documents, puis fait ce que tu demandes. Il n'y a qu'une entrée : son texte ne repart pas en note à côté.
  const kept = []
  const doc = input.docs.length === 1 ? texts.join('\n\n') : ''
  for (const d of input.docs) {
    try { await keepInbound(env.DB, { ...d, consigne, text: doc }); kept.push(d.name) } catch (e) { input.skipped.push(e && e.message ? e.message : String(e)) }
  }
  if (input.docs.length && !kept.length) return reply(`Fichier non gardé : ${input.skipped.join(', ')}`, 413)
  if (!page) { if (!kept.length) parts.push(...[...new Set(texts)]) }
  else { const said = texts.join('\n').replace(link, '').replace(/\s+/g, ' ').trim(); if (said) parts.push(`Texte partagé avec le lien : ${said}`) }
  if (kept.length && !parts.length) {
    const lost = input.skipped.length ? `\nIgnoré : ${input.skipped.join(', ')}` : ''
    return reply(`Envoyé au Cockpit ✓ (${kept.length > 1 ? `${kept.length} documents` : 'document'})\n${kept.map((n) => `« ${n} »`).join(', ')}${consigne ? `\nConsigne : ${consigne}` : ''}${lost}`)
  }
  // Une image de billet ou de facture est aussi un document : l'app en décide, d'après ce qui a été lu
  // V0.76 : et l'app la relève pour la montrer à l'IA qui décide, puis la garder avec l'élément rangé
  let keptImage = ''
  if (images.length === 1 && read && !page) {
    const { type, buf } = images[0]
    keptImage = await keepInbound(env.DB, { name: `Image.${/png/i.test(type) ? 'png' : /webp/i.test(type) ? 'webp' : 'jpg'}`, type, buf, kind: 'image', text: parts.join('\n\n') }).catch(() => '')
  }
  if (input.skipped.length) parts.push(`[ignoré : ${input.skipped.join(', ')}]`)
  const contenu = parts.join('\n\n').trim().replace(/\n-{3,}\n/g, '\n— — —\n').slice(0, MAX_BIG - 600)
  if (!contenu && !consigne) return reply('Rien à capturer : partage une image, un document, un texte ou dicte une consigne', 400)
  const body = contenu ? `Jarvis ${consigne}\n---\n${contenu}${keptImage ? `\n\n[image gardée : ${keptImage}]` : ''}` : `Jarvis ${consigne}`
  const db = env.DB
  await ensureSchema(db)
  const count = await db.prepare('SELECT COUNT(*) AS n FROM entries WHERE box = ?').bind('to-cockpit').first()
  if ((count?.n ?? 0) >= MAX_PENDING) return reply('Casier plein : ouvre le Cockpit pour le relever', 429)
  await db.prepare('INSERT INTO entries (box, at, body) VALUES (?, ?, ?)').bind('to-cockpit', new Date().toISOString(), body).run()
  const pageWhat = page ? (page.kind === 'instagram' ? `${page.media === 'reel' ? 'Reel lu' : 'publication lue'}${page.transcribed ? ', audio écouté' : page.audio === 'blocked' ? ' sans l’audio (musique protégée)' : ''}` : page.kind === 'maps' ? 'lieu lu' : page.kind === 'youtube' || page.kind === 'tiktok' ? `vidéo ${page.site} lue` : 'page lue') : ''
  const what = [pageWhat, kept.length ? `${kept.length} document${kept.length > 1 ? 's' : ''}` : '', read ? `${read} image${read > 1 ? 's' : ''} lue${read > 1 ? 's' : ''}` : '', heard ? `${heard} vocal${heard > 1 ? 'aux' : ''} transcrit${heard > 1 ? 's' : ''}` : '', wall && !read && !page ? 'publication Instagram non lue : Instagram demande l’appli' : '', texts.length && !page && !kept.length ? 'texte reçu' : ''].filter(Boolean).join(' + ')
  const shown = page ? String(page.text).replace(/^Légende : /, '') : contenu
  const peek = shown.replace(/\s+/g, ' ').slice(0, 90)
  return reply(`Envoyé au Cockpit ✓${what ? ` (${what})` : ''}${consigne ? `\nConsigne : ${consigne}` : ''}${peek ? `\n« ${peek}${shown.length > 90 ? '…' : ''} »` : ''}`)
}

/** `connectImpl` : pour les tests seulement (fausse boîte IMAP) ; en vrai, la connexion TCP de Cloudflare. */
export async function handle(request, env, fetchImpl = fetch, connectImpl) {
  const res = await route(request, env, fetchImpl, connectImpl)
  const origin = allowedOrigin(request.headers.get('Origin'), env)
  try { res.headers.set('Access-Control-Allow-Origin', origin) } catch { /* en-têtes figés : on garde ceux d'origine */ }
  return res
}

async function route(request, env, fetchImpl, connectImpl) {
  const url = new URL(request.url)
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (url.pathname === '/health') {
    const base = env.DB ? 'base OK' : 'base D1 manquante (liaison DB)'
    const cle = env.TOKEN ? 'clé OK' : 'clé manquante (secret TOKEN)'
    const raccourci = env.SHORTCUT_TOKEN ? ' · clé raccourcis OK' : ''
    const gate = env.MAILGATE ? ' · e-mails relevés depuis l’Europe' : ''
    return reply(`ok cockpit-mailbox 2 · ${base} · ${cle}${raccourci}${gate}`)
  }
  // V0.30 : liste partagée en lecture seule, le seul accès public (lien impossible à deviner)
  const pub = url.pathname.match(/^\/s\/([^/]+)\/?$/)
  if (pub && request.method === 'GET') return servePublicShare(env, pub[1])
  // V0.31.2 : billet ou confirmation lié à un événement du Calendrier (lien de 24 caractères aléatoires)
  const file = url.pathname.match(/^\/f\/([^/]+)\/?$/)
  if (file && request.method === 'GET') return servePublicFile(env, file[1])
  // V0.31 : retour de la connexion Google (public, protégé par un état à usage unique)
  if (url.pathname === '/oauth/google/callback' && request.method === 'GET' && env.DB) return googleCallback(env, url, fetchImpl)
  if (!env.TOKEN || !env.DB) return reply('Worker incomplet : ajoute la variable TOKEN et la liaison D1 « DB ».', 500)
  const key = keyOf(request, url)
  const path = url.pathname.replace(/\/$/, '')
  // V0.30 : clé des raccourcis (secret SHORTCUT_TOKEN), révocable seule. Elle ne sait que déposer :
  // /capture et l'écriture dans le casier to-cockpit. Elle ne lit rien et n'appelle pas l'IA directement.
  if (env.SHORTCUT_TOKEN && sameSecret(key, env.SHORTCUT_TOKEN) && !sameSecret(key, env.TOKEN)) {
    if (path === '/capture') return handleCapture(request, env, fetchImpl)
    // V0.46.1 : relais des e-mails La Poste reçus par Mail sur l'iPhone (dépôt seulement)
    if (path === '/mail/push' && request.method === 'POST') return handleMail(request, env, path, url, reply, fetchImpl, connectImpl)
    if (path === '/box/to-cockpit' && request.method === 'POST' && !url.searchParams.has('replace')) { /* dépôt simple : suite plus bas */ }
    else return reply('Clé des raccourcis : dépôt seulement', 403)
  } else if (!sameSecret(key, env.TOKEN)) return reply('Clé refusée', 401)

  if (path === '/capture') return handleCapture(request, env, fetchImpl)
  if (path === '/inbound' || path.startsWith('/inbound/')) return handleInbound(request, env, path, reply)
  if (path === '/folder' || path.startsWith('/folder/')) return handleFolder(request, env, path, reply)
  if (path === '/share' || path.startsWith('/share/')) return handleShare(request, env, path, reply)
  const del = path.match(/^\/files\/([^/]+)\/delete$/)
  if (del && request.method === 'POST') return reply((await deleteFile(env, del[1])) ? 'ok' : 'Introuvable', 200)
  if (path === '/backup' || path.startsWith('/backup/')) return handleBackup(request, env, path, reply)
  if (url.pathname.startsWith('/ai/')) return handleAi(request, env, url.pathname.replace(/\/$/, ''), fetchImpl)
  if (url.pathname.replace(/\/$/, '') === '/read') {
    if (request.method !== 'POST') return reply('Méthode refusée', 405)
    let input
    try { input = await request.json() } catch { return reply('JSON invalide', 400) }
    const r = await readFull(env, input?.url, fetchImpl, input ?? {})
    if (r.error) return reply(r.error, r.status ?? 422)
    await countUsage(env.DB, 'lecture-lien')
    return reply(JSON.stringify(r), 200, 'application/json; charset=utf-8')
  }
  // V0.27 → V0.31 : centre e-mails (relève, index, actions dans la boîte, comptes Google) : voir mailcenter.js
  // V0.43 : tout ce qui se connecte à une boîte passe par la boîte aux lettres e-mails (objet durable en Europe)
  if (path.startsWith('/mail/')) {
    const g = GATE_PATHS.has(path) ? mailGate(env) : null
    if (g) { const r = await g.fetch(request); return new Response(r.body, r) }
    return handleMail(request, env, path, url, reply, fetchImpl, connectImpl)
  }
  // V0.79 : dossier de travail et compte rendu de ce que Jarvis a fait app fermée
  if (path.startsWith('/work/')) return handleWork(request, env, path, reply)
  // V0.80 : confier une mission ; les étapes avancent dans l'objet durable, app fermée comprise
  if (path.startsWith('/mission/')) {
    const g = mailGate(env)
    return handleMission(request, env, path, reply, {
      ask: missionAsker(env, fetchImpl), budget: async () => ({ usd: await monthCost(env.DB), cap: Number(env.AI_MONTHLY_CAP ?? 10) }),
      wake: g ? async () => { await g.fetch('https://boites-mail/gate/mission', { method: 'POST' }) } : undefined,
    })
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
    if (box === 'to-cockpit') await dropAhead(db, upto)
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
    // V0.37 : le résumé du widget part aussi dans Google Drive (widget Claude), si un Drive est connecté
    if (box === 'widget') {
      const { mirrorWidget } = await import('./drive.js')
      await mirrorWidget(env, body, fetchImpl).catch(async (e) => {
        const { mailState, saveMailState } = await import('./mailcenter.js')
        const d = await mailState(db, 'drive')
        if (d.user) await saveMailState(db, 'drive', { ...d, error: String(e?.message ?? e).slice(0, 200) })
      })
    }
    return reply(`ok ${r.meta?.last_row_id ?? ''}`.trim())
  }

  if (request.method === 'GET') {
    const { results = [] } = await db.prepare('SELECT seq, at, body FROM entries WHERE box = ? ORDER BY seq').bind(box).all()
    const cursor = results.length ? results[results.length - 1].seq : 0
    if (url.searchParams.get('format') === 'json') {
      // V0.79 : la fiche déjà préparée app fermée part avec son partage
      const ahead = box === 'to-cockpit' && results.length ? await takeAhead(db) : new Map()
      return reply(JSON.stringify({ cursor, entries: results.map((e) => ({ seq: e.seq, at: e.at, text: e.body, ...(ahead.has(e.seq) ? { ahead: ahead.get(e.seq) } : {}) })) }), 200, 'application/json; charset=utf-8')
    }
    return reply([...results.map((e) => e.body), `#cursor:${cursor}`].join('\n'))
  }

  return reply('Méthode refusée', 405)
}

export { pollMail }

// ─── Boîte aux lettres e-mails (V0.43) ───────────────────────────────────────
/*
 * Un Worker ordinaire tourne dans le centre Cloudflare le plus proche de qui l'appelle (Helsinki, Oslo,
 * Paris…) et le déclencheur planifié n'importe où : La Poste voyait des connexions venir de pays différents
 * à quelques minutes d'écart, le signe d'un compte piraté. Toutes les connexions aux boîtes passent
 * désormais par un objet durable unique, créé une fois pour toutes en Europe de l'Ouest : même endroit,
 * une opération à la fois, et une connexion ouverte resservie aux gestes qui s'enchaînent.
 * Sans la liaison MAILGATE (wrangler.toml), tout fonctionne comme avant, depuis le Worker.
 */
const GATE_PATHS = new Set(['/mail/probe', '/mail/check', '/mail/read', '/mail/attachment', '/mail/act', '/mail/sender', '/mail/folders', '/mail/folders/save', '/mail/older'])
function mailGate(env) {
  const ns = env.MAILGATE
  if (!ns?.idFromName) return null
  // V0.43.1 : région réglable (variable MAIL_REGION : weur par défaut, apac depuis l'Asie…).
  // Un objet durable ne déménage jamais : changer de région en crée un nouveau, là-bas.
  const region = /^(weur|eeur|enam|wnam|apac|apac-ne|apac-se|oc)$/.test(env.MAIL_REGION ?? '') ? env.MAIL_REGION : 'weur'
  return ns.get(ns.idFromName(region === 'weur' ? 'boites-mail' : `boites-mail-${region}`), { locationHint: region })
}

/** V0.79 : une demande à Claude pour le travail app fermée, avec son coût. */
async function askClosed(env, fetchImpl, { feature, system, messages }) {
  const before = await monthCost(env.DB)
  const out = await claudeWithEscalation(env, fetchImpl, { model: CLAUDE_FAST, feature, json: true, until: Date.now() + 90_000, system: system.map((t, i) => (i === 0 ? t + JSON_RULE : t)), messages, maxTokens: 6000, effort: 'low' })
  await countUsage(env.DB, out.model === CLAUDE_SMART ? 'sonnet' : 'haiku')
  return { text: jsonOnly(out.text), usd: Math.max(0, (await monthCost(env.DB)) - before) }
}
/** V0.80 : une étape de mission. Pas de relais à Sonnet quand Haiku échoue : la mission réessaie elle-même, son budget est compté. */
const costOf = (model, u) => { const p = PRICES[model]; return ((u.tin ?? 0) * p[0] + (u.tout ?? 0) * p[1] + (u.tcache ?? 0) * p[2]) / 1e6 + (u.searches ?? 0) * SEARCH_PRICE }
/** Un appel coupé ne dit pas ce qu'il a coûté : on le compte quand même, au plus large. */
const LOST = 0.03
async function askMission(env, fetchImpl, { model: tier, feature, system, messages, tools, maxTokens, until, effort }) {
  const model = tier === 'smart' ? CLAUDE_SMART : CLAUDE_FAST
  const t0 = Date.now()
  try {
    const out = await claudeCall(env, fetchImpl, { model, system: system.map((t, i) => (i === 0 ? t + JSON_RULE : t)), messages, tools, maxTokens, effort: effort ?? 'low', until: until ?? t0 + 120_000 })
    await logCall(env.DB, { feature, model, ...out.usage, ms: Date.now() - t0, ok: true })
    await countUsage(env.DB, tier === 'smart' ? 'sonnet' : 'haiku')
    return { text: jsonOnly(out.text), usd: costOf(model, out.usage), searches: out.usage.searches, urls: out.urls }
  } catch (e) {
    if (e?.status === 402) throw e
    await logCall(env.DB, { feature, model, ...(e?.usage ?? {}), ms: Date.now() - t0, ok: false })
    throw Object.assign(new Error(e?.message ?? 'échec'), { status: e?.status, usd: costOf(model, e?.usage ?? {}) + LOST, searches: Math.max(tools ? 1 : 0, e?.usage?.searches ?? 0) })
  }
}
const missionAsker = (env, fetchImpl) => (env.ANTHROPIC_KEY ? (o) => askMission(env, fetchImpl, o) : undefined)

const askerOf = (env, fetchImpl) => (env.ANTHROPIC_KEY ? (o) => askClosed(env, fetchImpl, o) : undefined)
const workOnce = (env, fetchImpl = fetch) => runWork(env, { fetchImpl, ask: askerOf(env, fetchImpl) })
const sharesOnce = (env, fetchImpl = fetch) => prepareShares(env, { ask: askerOf(env, fetchImpl), imageOf: (id) => inboundImage(env.DB, id) })

export class MailGate {
  constructor(state, env) {
    this.state = state
    this.env = env
    keepSessions(true)
  }
  async fetch(request) {
    const url = new URL(request.url)
    const path = url.pathname.replace(/\/$/, '')
    try {
      // V0.79 : le travail app fermée se fait ici, où le calcul n'est pas compté à 10 ms
      if (path === '/gate/work') return reply(JSON.stringify(await workOnce(this.env)), 200, 'application/json; charset=utf-8')
      if (path === '/gate/shares') return reply(String(await sharesOnce(this.env)))
      // V0.80 : l'alarme mène la mission, une étape à la fois ; une coupure la relance toute seule
      if (path === '/gate/mission') { await this.state.storage.setAlarm(Date.now() + 100); return reply('OK') }
      if (path === '/gate/poll') return reply(JSON.stringify(await pollMail(this.env, undefined, new Date(), fetch, true)), 200, 'application/json; charset=utf-8')
      return await handleMail(request, this.env, path, url, reply, fetch)
    } catch (e) {
      return reply(`Erreur : ${e && e.message ? e.message : e}`, 500)
    }
  }
  async alarm() {
    const wait = await advanceMission(this.env, { ask: missionAsker(this.env, fetch) })
    if (wait !== null) await this.state.storage.setAlarm(Date.now() + Math.max(100, wait))
  }
}

export default {
  async fetch(request, env, ctx) {
    try {
      const res = await handle(request, env)
      // V0.79 : un partage est compris aussitôt : le raccourci a déjà sa réponse, la fiche se prépare derrière
      const path = new URL(request.url).pathname.replace(/\/$/, '')
      if (res.ok && request.method === 'POST' && (path === '/capture' || path === '/box/to-cockpit')) {
        const g = mailGate(env)
        if (g) ctx?.waitUntil?.(g.fetch('https://boites-mail/gate/shares', { method: 'POST' }).catch(() => null))
      }
      return res
    } catch (e) {
      return reply(`Erreur : ${e && e.message ? e.message : e}`, 500)
    }
  },
  // V0.23 : les notifications dues partent vers l'iPhone (chaque minute depuis la V0.66, pour sonner à l'heure)
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runDuePushes(env).catch(() => null))
    // V0.27 : les e-mails, tous les quarts d'heure
    // V0.43 : relevés depuis la boîte aux lettres e-mails (Europe), jamais depuis le centre où tombe le déclencheur
    if (new Date(event.scheduledTime ?? Date.now()).getUTCMinutes() % 15 === 0) {
      const g = mailGate(env)
      // V0.79 : puis Jarvis regarde ce qui a changé, e-mails compris
      ctx.waitUntil((g ? g.fetch('https://boites-mail/gate/poll', { method: 'POST' }) : pollMail(env, undefined, new Date(), fetch, true)).catch(() => null)
        .then(() => (g ? g.fetch('https://boites-mail/gate/work', { method: 'POST' }) : workOnce(env))).catch(() => null)
        // V1.03 : et le widget Claude suit, même Cockpit fermé
        .then(() => import('./drive.js')).then((d) => d.refreshMirror(env)).catch(() => null))
      // V0.80 : une mission restée en plan repart
      ctx.waitUntil(missionRunning(env.DB).then((on) => (on && g ? g.fetch('https://boites-mail/gate/mission', { method: 'POST' }) : null)).catch(() => null))
    }
  },
}
