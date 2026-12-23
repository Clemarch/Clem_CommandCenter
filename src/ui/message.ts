/** V0.61 : un message coupé en deux : ce qui s'est passé, puis sur quoi. « Tâche créée : Appeler maman » → titre et détail. */
export type Tone = 'ok' | 'warn'

const FAILED = /impossible|refus[ée]|indisponible|illisible|hors ligne|erreur|en échec|pas compris|non enregistrée?\b|introuvable/i

export function splitMessage(message: string): { title: string; detail?: string } {
  const text = message.replace(/^Jarvis IA · /, '').replace(/^⚠️\s*/, '').trim()
  let depth = 0
  for (let i = 0; i < text.length && i <= 44; i++) {
    const ch = text[i]
    if (ch === '«' || ch === '(') depth++
    else if (ch === '»' || ch === ')') depth--
    else if (i > 0 && depth <= 0 && (ch === '\n' || text.startsWith(' : ', i) || text.startsWith(' · ', i))) {
      const detail = text.slice(ch === '\n' ? i + 1 : i + 3).trim()
      if (!detail) return { title: text.slice(0, i) }
      // « Photos reprises : 1 » : un simple nombre reste sur la même ligne
      if (detail.length > 3) return { title: text.slice(0, i), detail }
    }
  }
  return { title: text }
}

/** Sans indication, un message annulable est une réussite, et un échec se reconnaît à ses mots. */
export const toneOf = (message: string, undoable: boolean): Tone | undefined => (undoable ? 'ok' : FAILED.test(message) ? 'warn' : undefined)
