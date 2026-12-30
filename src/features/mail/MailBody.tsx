/**
 * V0.39 : le corps d'un e-mail, lisible.
 * - « Lecture » : le texte mis en forme comme une note (titres, puces, gras, liens courts), la partie citée repliée.
 * - « Original » : l'e-mail tel qu'envoyé, dans un cadre isolé (aucun script, images distantes bloquées
 *   tant que tu ne les demandes pas : elles servent souvent à savoir si tu as ouvert le message).
 */
import { useMemo, useState } from 'react'
import { RichText } from '../../ui/RichText'

/** Début de la partie citée : « > … » ou « Le … a écrit : ». */
const QUOTED = /\n(?:>[^\n]*\n?){2,}|\n(?:Le .{6,80} a écrit ?:|On .{6,80} wrote:|-----Original Message-----|De ?: .+\nEnvoyé ?:)/

export function splitQuoted(text: string): { main: string; quoted: string } {
  const i = text.search(QUOTED)
  if (i < 40) return { main: text, quoted: '' }
  return { main: text.slice(0, i).trim(), quoted: text.slice(i).trim() }
}

export function originalDoc(html: string, images: boolean): string {
  const img = images ? 'https: data: cid:' : 'data:'
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src ${img}; font-src data:"><meta name="viewport" content="width=device-width, initial-scale=1"><base target="_blank"><style>html,body{margin:0;padding:8px;background:#fff;color:#1c1c1e;font:15px/1.45 -apple-system,system-ui,sans-serif;word-break:break-word}img{max-width:100%;height:auto}table{max-width:100%!important}</style></head><body>${html}</body></html>`
}

export function MailBody({ text, html }: { text: string; html?: string }) {
  const [mode, setMode] = useState<'read' | 'original'>('read')
  const [images, setImages] = useState(false)
  const [showQuoted, setShowQuoted] = useState(false)
  const { main, quoted } = useMemo(() => splitQuoted(text), [text])
  const doc = useMemo(() => (html ? originalDoc(html, images) : ''), [html, images])

  return (
    <div className="space-y-1.5">
      {html && (
        <div className="flex items-center gap-1.5 px-1" role="tablist" aria-label="Affichage du message">
          {(['read', 'original'] as const).map((k) => (
            <button key={k} role="tab" aria-selected={mode === k} className={`rounded-full px-3 py-1 text-[12.5px] font-semibold ${mode === k ? 'bg-ink text-bg' : 'bg-bg-3 text-ink-2'}`} onClick={() => setMode(k)}>
              {k === 'read' ? 'Lecture' : 'Original'}
            </button>
          ))}
          {mode === 'original' && !images && <button className="ml-auto text-[12.5px] font-semibold text-accent" onClick={() => setImages(true)}>Afficher les images</button>}
        </div>
      )}
      {mode === 'original' && html ? (
        <iframe title="Message d'origine" className="h-[70vh] w-full rounded-xl border-0 bg-white" sandbox="allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" srcDoc={doc} />
      ) : (
        <div className="rounded-xl bg-bg-2 p-3 text-[15px] leading-relaxed break-words text-ink">
          {main ? <RichText text={main} /> : <p className="text-ink-3">(message vide)</p>}
          {quoted && (
            showQuoted
              ? <div className="mt-2 border-l-2 border-ink-3/40 pl-3 text-[14px] text-ink-2"><RichText text={quoted.replace(/^> ?/gm, '')} /></div>
              : <button className="mt-2 rounded-full bg-bg-3 px-3 py-1 text-[12.5px] text-ink-2" onClick={() => setShowQuoted(true)}>… message cité</button>
          )}
        </div>
      )}
    </div>
  )
}
