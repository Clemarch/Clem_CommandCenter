/**
 * V0.75 : le seul endroit d'où l'app appelle l'IA. Un seul délai, dit au serveur, qui s'arrête juste avant ;
 * une relance quand le réseau ou le serveur a un raté ; et une erreur qui dit laquelle des trois c'était :
 * pas de réseau, réponse trop lente, ou service en panne.
 */

import type { AiImage } from '../../lib/aiImage'

/** Moteur de Jarvis (V0.23) : Auto (Haiku 5.5 par défaut, Sonnet 5.5 pour les demandes difficiles) ou Sonnet 5.5 toujours. */
export type AiEngine = 'auto' | 'sonnet'
export interface AiEndpoint { url: string; token: string; engine?: AiEngine }

/** network : la demande n'est pas partie ou la réponse s'est perdue ; timeout : trop lente ; server : le service a échoué ; refused : réglage, quota, plafond. */
export type AiFailure = 'network' | 'timeout' | 'server' | 'refused'

export class AiError extends Error {
  readonly why: AiFailure
  constructor(message: string, readonly status: number, why?: AiFailure) {
    super(message)
    this.why = why ?? (status === 0 ? 'network' : status === 504 || status === 524 ? 'timeout' : status >= 500 && status !== 503 ? 'server' : 'refused')
  }
}

/** Sonnet réfléchit plus longtemps : on lui laisse le temps de répondre (Haiku reprend par Sonnet en cas d'échec). */
export const aiTimeout = (_ep: AiEndpoint, tier: 'fast' | 'heavy' = 'fast') => (tier === 'heavy' ? 90000 : 60000)
/** Le serveur s'arrête un peu avant l'app : sa réponse, même un refus, a le temps d'arriver. */
const MARGIN = 3000
const RETRY_MS = 800

const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false
const noNetwork = () => new AiError(offline() ? 'Pas de réseau' : 'Connexion coupée avant la réponse de l’IA', 0)
const tooSlow = () => new AiError('L’IA a mis trop de temps à répondre', 504)

function refusal(status: number, text: string): AiError {
  if (status === 402) return new AiError(text.replace(/^IA \(Claude\) : /, 'Jarvis IA en pause : ') || 'Jarvis IA en pause : plafond mensuel atteint', 402)
  if (status === 503) return new AiError('IA non configurée (clé Claude ANTHROPIC_KEY manquante dans le Worker)', 503)
  if (status === 429) return new AiError('Trop de demandes à l’IA : réessaie dans une minute', 429)
  if (status === 504 || status === 524) return tooSlow()
  if (status >= 500) return new AiError(`Le service de l’IA a eu un raté (erreur ${status})`, status)
  return new AiError(`IA : erreur ${status}`, status)
}

interface SendOpts<T> { type: string; fetchImpl?: typeof fetch; timeout: number; body: (left: number) => BodyInit; read: (res: Response) => Promise<T> }

/** Envoie, lit, et recommence une seule fois après une coupure ou une panne (jamais après une réponse trop lente : l'attente doublerait). */
async function send<T>(ep: AiEndpoint, path: string, o: SendOpts<T>): Promise<T> {
  const end = Date.now() + o.timeout
  for (let attempt = 1; ; attempt++) {
    const left = end - Date.now()
    const ctrl = new AbortController()
    let late = false
    const timer = setTimeout(() => { late = true; ctrl.abort() }, left)
    try {
      // La lecture compte dans le délai : une réponse qui s'arrête en route n'attend pas pour toujours
      const res = await (o.fetchImpl ?? fetch)(ep.url + path, { method: 'POST', body: o.body(left), cache: 'no-store', signal: ctrl.signal, headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': o.type } })
      if (!res.ok) throw refusal(res.status, await res.text().catch(() => ''))
      return await o.read(res)
    } catch (e) {
      const err = late ? tooSlow() : e instanceof AiError ? e : noNetwork()
      const again = attempt === 1 && (err.why === 'server' || (err.why === 'network' && !offline())) && end - Date.now() > 10_000
      if (!again) throw err
    } finally { clearTimeout(timer) }
    await new Promise((r) => setTimeout(r, RETRY_MS))
  }
}

/** Un fichier (image, son) envoyé tel quel ; la réponse est du JSON. */
export const aiUpload = <T>(ep: AiEndpoint, path: string, blob: Blob, type: string, opts: { fetchImpl?: typeof fetch; timeout?: number } = {}): Promise<T> =>
  send(ep, path, { type, fetchImpl: opts.fetchImpl, timeout: opts.timeout ?? 20000, body: () => blob, read: async (r) => (await r.json()) as T })

export interface ChatPayload { messages: Array<{ role: string; content: string }>; json?: boolean; search?: boolean; /** Recherches web au plus (3 sinon). */ maxSearch?: number; /** V0.76 : images montrées avec le dernier message. */ images?: AiImage[]; maxTokens?: number; engine?: AiEngine; tier?: 'fast' | 'heavy'; feature?: string }

/**
 * Une demande à Claude, et le texte de sa réponse.
 * `onText` : reçoit la réponse déjà écrite, à chaque morceau ('' quand Sonnet recommence).
 */
export async function aiChat(ep: AiEndpoint, payload: ChatPayload, opts: { fetchImpl?: typeof fetch; timeout?: number; onText?: (soFar: string) => void } = {}): Promise<string> {
  return send(ep, '/ai/chat', {
    type: 'application/json', fetchImpl: opts.fetchImpl, timeout: opts.timeout ?? aiTimeout(ep, payload.tier),
    body: (left) => JSON.stringify({ ...payload, deadline: Math.max(5000, left - MARGIN), ...(opts.onText ? { stream: true } : {}) }),
    read: (res) => (opts.onText && res.body && /ndjson/.test(res.headers.get('Content-Type') ?? '') ? readStream(res.body, opts.onText) : res.json().then((j: { content?: string }) => j.content ?? '')),
  })
}

interface Line { t?: string; restart?: boolean; content?: string; error?: string; status?: number }

async function readStream(body: ReadableStream<Uint8Array>, onText: (soFar: string) => void): Promise<string> {
  const reader = body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let text = ''
  let final: string | undefined
  const take = (raw: string) => {
    if (!raw.trim()) return
    const l = JSON.parse(raw) as Line
    if (l.error !== undefined) throw refusal(l.status ?? 502, l.error)
    if (l.content !== undefined) final = l.content
    else if (l.restart) onText(text = '')
    else if (l.t) onText(text += l.t)
  }
  for (;;) {
    const { done, value } = await reader.read()
    buf += dec.decode(value, { stream: !done })
    const lines = buf.split('\n')
    buf = lines.pop()!
    lines.forEach(take)
    if (done) break
  }
  take(buf)
  // Coupé en plein milieu : une moitié de réponse n'est pas une réponse
  if (final === undefined) throw noNetwork()
  return final
}

/** Le champ « answer » d'une réponse JSON encore en cours d'écriture, prêt à lire ; '' tant qu'il n'a pas commencé. */
export function partialAnswer(json: string): string {
  const m = /"answer"\s*:\s*"((?:[^"\\]|\\.)*)/s.exec(json)
  if (!m) return ''
  // Un échappement coupé en deux (« \u00 ») attend la suite
  const raw = m[1].replace(/\\u[0-9a-fA-F]{0,3}$/, '')
  try { return JSON.parse(`"${raw.replace(/\n/g, '\\n')}"`) as string } catch { return '' }
}
