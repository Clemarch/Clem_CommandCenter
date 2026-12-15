import type { Page } from '@playwright/test'

/** Boîte aux lettres simulée : répond comme le Worker, sans réseau ni vraie boîte. */
export const BOX = 'https://box.example'

interface Mail { id: string; acc: string; box: string; at: string; from: string; sender: string; subject: string; snippet: string; kind: 'jarvis' | 'aside'; cat: string; seen: boolean; state: string; why?: string; unsub?: string; oneClick?: boolean }
export interface Call { url: string; body: string | null }

/** `unmapped` : la boîte n'a pas encore ses dossiers (Spam échoue tant qu'ils ne sont pas choisis). */
export async function mockMailbox(page: Page, opts: { unmapped?: boolean } = {}): Promise<Call[]> {
  let mapped = !opts.unmapped
  const iso = (h: number) => new Date(Date.now() - h * 3600e3).toISOString()
  const msgs: Mail[] = [
    { id: 'a1', acc: 'imap', box: 'La Poste', at: iso(1), from: 'Veepee <news@veepee.fr>', sender: 'veepee.fr', subject: 'Ventes privées : -70 % ce soir', snippet: 'Découvrez nos ventes du jour.', kind: 'aside', cat: 'newsletter', seen: false, state: 'new', unsub: 'https://veepee.fr/unsub', oneClick: true },
    { id: 'a2', acc: 'imap', box: 'La Poste', at: iso(2), from: 'FlixBus <noreply@flixbus.fr>', sender: 'flixbus.fr', subject: 'Votre réservation Paris → Lille', snippet: 'Départ le 20 décembre à 8 h 15.', kind: 'jarvis', cat: 'action', seen: false, state: 'new', why: 'Mot d’action repéré : « réservation »' },
    { id: 'a3', acc: 'imap', box: 'La Poste', at: iso(3), from: 'Léa Martin <lea@exemple.fr>', sender: 'lea@exemple.fr', subject: 'Projet de groupe', snippet: 'On se voit mardi pour finir la présentation ?', kind: 'jarvis', cat: 'personne', seen: false, state: 'new', why: 'Écrit par une personne' },
  ]
  const VIEWS: Record<string, (m: Mail) => boolean> = {
    todo: (m) => m.kind === 'jarvis' && m.state === 'new', aside: (m) => m.kind === 'aside' && m.state === 'new', important: (m) => ['sent', 'kept'].includes(m.state),
    done: (m) => ['archived', 'trashed'].includes(m.state), spam: (m) => m.state === 'spam', later: (m) => m.state === 'snoozed', waiting: (m) => m.state === 'waiting', all: () => true,
  }
  const STATE: Record<string, string> = { archive: 'archived', trash: 'trashed', spam: 'spam', analyse: 'sent', snooze: 'snoozed', keep: 'kept', restore: 'new', wait: 'waiting' }
  const calls: Call[] = []
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  await page.route(`${BOX}/**`, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    calls.push({ url: url.pathname + url.search, body: req.postData() })
    const json = (v: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(v), headers: cors })
    if (url.pathname === '/mail/status' || url.pathname === '/mail/probe') return json({ configured: true, boxes: [{ key: 'imap', box: 'La Poste', read: 3, kept: 2, aside: 1, state: 'ok', mapped }] })
    if (url.pathname === '/mail/list') {
      const view = url.searchParams.get('view') ?? 'todo'
      const counts = Object.fromEntries(Object.entries(VIEWS).map(([k, f]) => [k, msgs.filter(f).length]))
      return json({ messages: msgs.filter(VIEWS[view] ?? VIEWS.todo), counts, senders: [], open: { imap: 2 }, week: { received: 3, important: 1, analysed: 0, trashed: 0, archived: 0 } })
    }
    if (url.pathname === '/mail/read') return json({ ...msgs[1], text: 'Bonjour,\n\nVotre réservation est confirmée.\nArrivée : 10 h 45, Lille Europe.', attachments: [] })
    if (url.pathname === '/mail/folders') return json({ acc: 'imap', box: 'La Poste', folders: [{ name: 'INBOX', label: 'INBOX' }, { name: 'QUARANTAINE', label: 'QUARANTAINE' }, { name: 'Corbeille', label: 'Corbeille' }], map: null, guess: { junk: '', trash: 'Corbeille', archive: '' } })
    if (url.pathname === '/mail/folders/save') { mapped = true; return json({ acc: 'imap', map: JSON.parse(req.postData() ?? '{}').map }) }
    if (url.pathname === '/mail/act') {
      const b = JSON.parse(req.postData() ?? '{}') as { ids?: string[]; action?: string }
      if (b.action === 'spam' && !mapped) return json({ done: [], failed: (b.ids ?? []).map((id) => ({ id, error: 'Dossier Indésirables introuvable : choisis-le dans « Dossiers de la boîte »' })) })
      const hit = msgs.filter((m) => b.ids?.includes(m.id))
      for (const m of hit) if (b.action && STATE[b.action]) m.state = STATE[b.action]
      return json({ done: hit.map((m) => m.id), failed: [] })
    }
    if (url.pathname.startsWith('/box/')) return json({ cursor: 0, entries: [] })
    if (url.pathname === '/ai/status') return json({ ok: true, claude: true, groq: true, calls: [], today: {}, days: [], month: { usd: 1.2, cap: 10 } })
    if (url.pathname === '/ai/chat') return json({ content: 'Salut Léa,\n\nOk pour mardi, je prépare les slides.\n\nÀ plus,' })
    if (url.pathname === '/mail/rules') return json({ important: [], aside: [], ignore: [] })
    if (url.pathname === '/mail/guide') return json({ text: '', lessons: [] })
    if (url.pathname === '/mail/suggest') return json({ suggestions: [] })
    return json({})
  })
  return calls
}
