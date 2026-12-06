/**
 * Reconnaissance vocale du navigateur (Web Speech API), en français.
 * Disponible dans Safari ; dans une PWA installée sur l'écran d'accueil, iOS peut la refuser :
 * dans ce cas on se rabat sur la dictée du clavier (🎙), qui marche toujours.
 */
type Rec = {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void; stop(): void; abort(): void
}
type RecCtor = new () => Rec

function ctor(): RecCtor | undefined {
  const w = window as unknown as { SpeechRecognition?: RecCtor; webkitSpeechRecognition?: RecCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition
}

export const speechSupported = () => typeof window !== 'undefined' && Boolean(ctor())

export interface Listening { stop: () => void; abort: () => void }

/** Écoute une phrase. `onText` reçoit le texte partiel puis final ; `onEnd` le texte final (ou une erreur). */
export function listen(onText: (t: string) => void, onEnd: (final: string, error?: string) => void): Listening | null {
  const C = ctor()
  if (!C) return null
  const r = new C()
  r.lang = 'fr-FR'
  r.interimResults = true
  r.continuous = false
  r.maxAlternatives = 1
  let text = ''
  let error: string | undefined
  r.onresult = (e) => {
    let s = ''
    for (let i = 0; i < e.results.length; i++) s += e.results[i][0].transcript
    text = s.trim()
    onText(text)
  }
  r.onerror = (e) => { error = e.error }
  r.onend = () => onEnd(text, error)
  try { r.start() } catch { return null }
  return { stop: () => r.stop(), abort: () => r.abort() }
}
