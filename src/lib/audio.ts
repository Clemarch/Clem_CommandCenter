/** Enregistrement audio brut, stocké localement (iOS : audio/mp4 AAC). */
export const MAX_AUDIO_MS = 5 * 60 * 1000

export function pickAudioMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined
  for (const m of ['audio/mp4', 'audio/aac', 'audio/webm;codecs=opus', 'audio/webm']) {
    if (MediaRecorder.isTypeSupported?.(m)) return m
  }
  return ''
}

export interface Recording {
  /** Flux du micro (pour mesurer le volume). */
  stream?: MediaStream
  stop: () => Promise<{ blob: Blob; durationMs: number }>
  cancel: () => void
}

export async function startRecording(): Promise<Recording> {
  const mime = pickAudioMime()
  if (mime === undefined) throw new Error("L'enregistrement audio n'est pas disponible ici.")
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
  const chunks: Blob[] = []
  const started = Date.now()
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data)
  rec.start(1000)
  const release = () => stream.getTracks().forEach((t) => t.stop())
  const timer = setTimeout(() => rec.state === 'recording' && rec.stop(), MAX_AUDIO_MS)
  return {
    stream,
    stop: () =>
      new Promise((res) => {
        rec.onstop = () => {
          clearTimeout(timer)
          release()
          res({ blob: new Blob(chunks, { type: rec.mimeType || mime || 'audio/mp4' }), durationMs: Date.now() - started })
        }
        if (rec.state === 'recording') rec.stop()
        else rec.onstop?.(new Event('stop'))
      }),
    cancel: () => {
      clearTimeout(timer)
      rec.onstop = null
      if (rec.state === 'recording') rec.stop()
      release()
    },
  }
}
