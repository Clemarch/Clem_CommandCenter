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
 *   POST /ai/chat                        JSON { messages, json?, search? } → réponse du modèle (Groq, gratuit ; search : recherche web)
 *   POST /ai/transcribe                  corps = audio → { text } (Whisper, français)
 *
 *   POST /capture                        (V0.10) feuille de partage « Vers Cockpit » : photos, captures d'écran,
 *                                        texte, e-mail, lien + une consigne (« note ça pour la Thaïlande »).
 *                                        Les images sont lues par l'IA (Groq vision) ; le tout est déposé
 *                                        dans to-cockpit sous la forme « Jarvis <consigne>\n---\n<contenu> ».
 *
 * Clé : en-tête « Authorization: Bearer <clé> » ou paramètre « ?key=<clé> ».
 * Réglages Cloudflare : variable secrète TOKEN, liaison D1 nommée DB ;
 * pour Jarvis IA (V0.4), variable secrète GROQ_KEY (clé gratuite sur console.groq.com).
 * V0.23 : variable secrète ANTHROPIC_KEY (facultative, payante à l'usage, console Anthropic) : Jarvis passe
 * sur Claude (Sonnet 5.5, ou Haiku 5.5 pour les phrases simples en mode Auto) et lit les PDF ; Groq reste
 * pour la dictée (Whisper), la recherche web et le secours si Claude ne répond pas.
 * Les clés restent ici, jamais dans l'app.
 * Depuis la V0.23, le Worker utilise le SDK Anthropic : déploie-le depuis GitHub (Workers Builds),
 * le copier-coller dans l'éditeur du tableau de bord ne suffit plus.
 *
 *   POST /ai/read                        (V0.23) JSON { pdf: base64, consigne? } → { text } : Claude lit le PDF (scans compris)
 *   /push/key, /push/subscribe, /push/schedule, /push/test   (V0.23) notifications iPhone : voir push.js.
 *                                        Elles partent grâce au déclencheur planifié (crons dans wrangler.toml).
 */

import Anthropic from '@anthropic-ai/sdk'
import { handlePush, runDuePushes } from './push.js'

const BOXES = new Set(['to-reminders', 'to-cockpit', 'widget', 'focus', 'to-calendar'])
const MAX_BODY = 64 * 1024
// Casier to-cockpit et /capture : un carnet de voyage ou un long PDF partagé peut dépasser 64 Ko
const MAX_BIG = 1024 * 1024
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

// ─── Claude (V0.23) ──────────────────────────────────────────────────────────
export const CLAUDE_SMART = 'claude-sonnet-5-5'
export const CLAUDE_FAST = 'claude-haiku-5-5'
const JSON_RULE = '\n\nRéponds uniquement avec un objet JSON valide, sans texte avant ni après, sans bloc de code.'

async function addUsage(db, kind, n) {
  if (!n) return
  try {
    await db.prepare('CREATE TABLE IF NOT EXISTS ai_usage (day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, kind))').run()
    await db.prepare('INSERT INTO ai_usage (day, kind, n) VALUES (?, ?, ?) ON CONFLICT(day, kind) DO UPDATE SET n = n + excluded.n').bind(new Date().toISOString().slice(0, 10), kind, n).run()
  } catch { /* le comptage ne doit jamais bloquer */ }
}

/** Modèle Claude pour cette demande : Sonnet 5.5, ou Haiku 5.5 en mode Auto pour une demande simple ; null = Groq. */
export function claudeModelFor(env, input) {
  if (!env.ANTHROPIC_KEY || input?.search === true) return null
  const engine = input?.engine === 'groq' || input?.engine === 'auto' ? input.engine : 'claude'
  if (engine === 'groq') return null
  return engine === 'auto' && input?.tier !== 'heavy' ? CLAUDE_FAST : CLAUDE_SMART
}

/** Un appel à Claude, avec le même contrat que Groq : du texte (JSON quand json est demandé). */
async function claudeCall(env, fetchImpl, { model, system, messages, maxTokens, effort }) {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_KEY, fetch: fetchImpl, maxRetries: 1, timeout: 60_000 })
  const params = {
    model,
    max_tokens: maxTokens,
    // Consigne fixe en premier : mise en cache, les appels suivants coûtent moins
    system: system ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] : undefined,
    messages,
    output_config: { effort },
  }
  // Sonnet 5.5 : en cas de refus par les filtres, l'API relance d'elle-même sur un modèle de secours
  const r = model === CLAUDE_SMART
    ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
    : await client.messages.create(params)
  await addUsage(env.DB, `in:${model}`, (r.usage?.input_tokens ?? 0) + (r.usage?.cache_creation_input_tokens ?? 0))
  await addUsage(env.DB, `cache:${model}`, r.usage?.cache_read_input_tokens ?? 0)
  await addUsage(env.DB, `out:${model}`, r.usage?.output_tokens ?? 0)
  if (r.stop_reason === 'refusal') throw new Error('refus')
  return r.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim()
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

const READ_PROMPT = `Lis ce document et retranscris en français, fidèlement et sans rien inventer, tout ce qui est utile : titres, dates, horaires, adresses, montants, numéros de réservation, noms, conditions, actions à faire.
Garde la structure (titres Markdown, listes, tableaux Markdown). Pas de commentaire avant ni après.`

/** Claude lit un PDF (texte ou scan) et le retranscrit en Markdown. */
async function readPdf(env, fetchImpl, b64, consigne) {
  return claudeCall(env, fetchImpl, {
    model: CLAUDE_SMART, maxTokens: 16000, effort: 'low', system: READ_PROMPT,
    messages: [{ role: 'user', content: [
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64 } },
      { type: 'text', text: consigne ? `Consigne de l'utilisateur : ${consigne}` : 'Retranscris ce document.' },
    ] }],
  })
}

/** Jarvis IA : Claude si la clé est là (V0.23), sinon Groq. Le Worker ne garde ni les phrases ni l'audio, seulement des compteurs par jour. */
async function handleAi(request, env, path, fetchImpl) {
  if (path === '/ai/status') {
    if (!env.GROQ_KEY && !env.ANTHROPIC_KEY) return reply('IA non configurée : ajoute le secret GROQ_KEY', 503)
    // Compteur d'usage (V0.17) : aujourd'hui, et les 30 derniers jours pour les Réglages
    const today = new Date().toISOString().slice(0, 10)
    const since = new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10)
    const { results = [] } = await env.DB.prepare('SELECT day, kind, n FROM ai_usage WHERE day >= ? ORDER BY day').bind(since).all().catch(() => ({ results: [] }))
    const todayRows = results.filter((r) => r.day === today)
    return reply(JSON.stringify({ ok: true, groq: Boolean(env.GROQ_KEY), claude: Boolean(env.ANTHROPIC_KEY), today: Object.fromEntries(todayRows.map((r) => [r.kind, r.n])), days: results.map((r) => ({ day: r.day, kind: r.kind, n: r.n })) }), 200, 'application/json; charset=utf-8')
  }
  if (request.method !== 'POST') return reply('Méthode refusée', 405)
  if (path === '/ai/read') {
    if (!env.ANTHROPIC_KEY) return reply('Lecture des PDF : ajoute le secret ANTHROPIC_KEY', 503)
    let input
    try { input = await request.json() } catch { return reply('JSON invalide', 400) }
    const b64 = String(input?.pdf ?? '').replace(/^data:application\/pdf;base64,/, '').replace(/\s/g, '')
    if (!b64 || b64.length > 30 * 1024 * 1024) return reply('PDF absent ou trop lourd (20 Mo au plus)', 400)
    try {
      const text = await readPdf(env, fetchImpl, b64, String(input?.consigne ?? '').slice(0, 500))
      await countUsage(env.DB, 'pdf')
      return reply(JSON.stringify({ text }), 200, 'application/json; charset=utf-8')
    } catch (e) { return reply(`Lecture du PDF : ${e && e.message ? e.message : e}`, 502) }
  }
  if (!env.GROQ_KEY && !(path === '/ai/chat' && env.ANTHROPIC_KEY)) return reply('IA non configurée : ajoute le secret GROQ_KEY', 503)
  const auth = { Authorization: `Bearer ${env.GROQ_KEY}` }
  if (path === '/ai/chat') {
    let input
    try { input = await request.json() } catch { return reply('JSON invalide', 400) }
    const messages = Array.isArray(input?.messages) ? input.messages.slice(0, 12) : null
    // Claude lit de longs contenus (notes, PDF retranscrits) ; Groq gratuit reste limité
    if (!messages || JSON.stringify(messages).length > (env.ANTHROPIC_KEY ? 400000 : 24000)) return reply('Messages invalides', 400)
    const cm = claudeModelFor(env, input)
    if (cm) {
      const wanted = Number.isInteger(input.maxTokens) ? Math.min(8000, Math.max(200, input.maxTokens)) : 1200
      const { system, messages: conv } = toClaude(messages, input.json === true)
      try {
        const text = await claudeCall(env, fetchImpl, { model: cm, system, messages: conv, maxTokens: Math.min(16000, wanted + 4000), effort: input.tier === 'heavy' ? 'medium' : 'low' })
        await countUsage(env.DB, cm === CLAUDE_SMART ? 'sonnet' : 'haiku')
        return reply(JSON.stringify({ content: input.json ? jsonOnly(text) : text, model: cm }), 200, 'application/json; charset=utf-8')
      } catch (e) {
        // Claude indisponible (crédit épuisé, panne, refus) : Groq prend le relais s'il est là
        await countUsage(env.DB, 'claude-erreur')
        if (!env.GROQ_KEY) return reply(`IA (Claude) : ${e && e.status ? `erreur ${e.status}` : 'indisponible'}`, 502)
      }
    }
    const model = CHAT_MODELS.has(input.model) ? input.model : (env.AI_MODEL || 'openai/gpt-oss-20b')
    // Recherche web (V0.16, « trouve-moi le site pour ça ») : outil browser_search de Groq, modèles GPT-OSS seulement,
    // incompatible avec la sortie JSON ; effort de raisonnement bas pour limiter les pages lues
    const search = input.search === true
    const body = search
      ? { model: model.startsWith('openai/gpt-oss') ? model : 'openai/gpt-oss-20b', messages, temperature: 0.1, max_completion_tokens: 2000, tools: [{ type: 'browser_search' }], tool_choice: 'required', reasoning_effort: 'low' }
      : { model, messages, temperature: 0.1, max_completion_tokens: Number.isInteger(input.maxTokens) ? Math.min(8000, Math.max(200, input.maxTokens)) : 1200, ...(input.json ? { response_format: { type: 'json_object' } } : {}) }
    const r = await fetchImpl(`${GROQ}/chat/completions`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    await countUsage(env.DB, search ? 'search' : 'chat')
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


// ─── Capture partagée (V0.10) ───────────────────────────────────────────────
// Le raccourci « Vers Cockpit » envoie un formulaire : champ « consigne » (dictée ou tapée, peut être vide),
// champ « texte » (texte, lien, e-mail, texte d'un PDF) et des fichiers images. Les images sont
// retranscrites par un modèle vision (3 par appel), puis tout part dans to-cockpit. Le Cockpit
// décide quoi en faire (note dans un projet, tâches extraites…) à sa prochaine ouverture.
// Rien n'est gardé ici en dehors du texte déposé (effacé une fois relevé).

const VISION_MODEL = 'qwen/qwen3.8-27b'
const VISION_BATCH = 3
const MAX_IMAGES = 9
const MAX_IMAGE = 8 * 1024 * 1024
const VISION_PROMPT = `Tu lis des photos ou des captures d'écran envoyées à une app personnelle de tâches et de notes.
Retranscris en français, fidèlement et sans rien inventer, toutes les informations utiles : textes, prix, tarifs, horaires, dates, adresses, numéros, noms, conditions.
Garde les tableaux et grilles tarifaires sous forme de tableau Markdown. Garde la langue d'origine des noms propres.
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
    const t = isImageType(f.type) ? f.type : sniffImage(buf)
    if (t) {
      if (/heic|heif/i.test(t)) out.skipped.push(`${f.name || 'image'} (HEIC : ajoute « Convertir l'image » en JPEG dans le raccourci)`)
      else if (buf.byteLength > MAX_IMAGE) out.skipped.push(`${f.name || 'image'} (trop lourde : ajoute « Redimensionner l'image »)`)
      else out.images.push({ type: t, buf })
    } else if (/^audio\/|^video\/mp4|m4a|opus|ogg/i.test(f.type || '') || /\.(m4a|mp3|wav|ogg|opus|aac|caf)$/i.test(f.name || '')) {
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

/** Retranscrit les images (Groq vision, 3 par appel). */
async function readImages(env, images, fetchImpl) {
  const parts = []
  for (let i = 0; i < images.length; i += VISION_BATCH) {
    const batch = images.slice(i, i + VISION_BATCH)
    const content = [{ type: 'text', text: VISION_PROMPT }, ...batch.map((im) => ({ type: 'image_url', image_url: { url: `data:${im.type};base64,${toBase64(im.buf)}` } }))]
    const r = await fetchImpl(`${GROQ}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.GROQ_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: env.VISION_MODEL || VISION_MODEL, messages: [{ role: 'user', content }], temperature: 0.1, max_completion_tokens: 2500 }),
    })
    await countUsage(env.DB, 'vision')
    if (!r.ok) { parts.push(`[${batch.length} image(s) non lue(s) : erreur IA ${r.status}${r.status === 429 ? ', quota du jour atteint' : ''}]`); continue }
    const j = await r.json()
    const text = String(j?.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
    parts.push(text || `[${batch.length} image(s) sans contenu lisible]`)
  }
  return parts.join('\n\n--- image suivante ---\n\n')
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
    if (!env.GROQ_KEY) parts.push(`[${images.length} image(s) reçue(s) mais non lue(s) : ajoute le secret GROQ_KEY pour l'analyse des photos]`)
    else { parts.push(await readImages(env, images, fetchImpl)); read = images.length }
  }
  // V0.23 : les PDF partagés sont lus par Claude (scans compris)
  let pdfRead = 0
  for (const p of input.pdfs.slice(0, 3)) {
    if (!env.ANTHROPIC_KEY) { parts.push(`[PDF « ${p.name} » reçu mais non lu : ajoute le secret ANTHROPIC_KEY, ou partage le texte du PDF]`); continue }
    try { parts.push(`PDF « ${p.name} » :\n${await readPdf(env, fetchImpl, toBase64(p.buf), input.consigne)}`); pdfRead++; await countUsage(env.DB, 'pdf') } catch (e) { parts.push(`[PDF « ${p.name} » non lu : ${e && e.message ? e.message : 'erreur'}]`) }
  }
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
  const url = new URL(request.url)
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (url.pathname === '/health') {
    const base = env.DB ? 'base OK' : 'base D1 manquante (liaison DB)'
    const cle = env.TOKEN ? 'clé OK' : 'clé manquante (secret TOKEN)'
    return reply(`ok cockpit-mailbox 2 · ${base} · ${cle}`)
  }
  if (!env.TOKEN || !env.DB) return reply('Worker incomplet : ajoute la variable TOKEN et la liaison D1 « DB ».', 500)
  if (!sameSecret(keyOf(request, url), env.TOKEN)) return reply('Clé refusée', 401)

  if (url.pathname.replace(/\/$/, '') === '/capture') return handleCapture(request, env, fetchImpl)
  if (url.pathname.startsWith('/ai/')) return handleAi(request, env, url.pathname.replace(/\/$/, ''), fetchImpl)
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
    if (body.length > (box === 'to-cockpit' || box === 'to-reminders' ? MAX_BIG : MAX_BODY)) return reply('Trop long', 413)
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
  // V0.23 : toutes les 5 minutes, les notifications dues partent vers l'iPhone
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runDuePushes(env).catch(() => null))
  },
}
