/**
 * Dictée à Jarvis (V0.20).
 * Dans l'app installée sur l'écran d'accueil, iOS laisse la reconnaissance vocale du navigateur
 * démarrer sans jamais rien renvoyer : le micro semblait ne rien faire. On enregistre donc l'audio
 * (MediaRecorder) et on le fait transcrire par Whisper via la boîte aux lettres, plus fiable en français.
 * L'enregistrement s'arrête seul après un silence, ou quand on touche à nouveau le micro.
 */
import { startRecording, type Recording } from './audio'

/** Vrai dans l'app ouverte depuis l'écran d'accueil (iOS). */
export const isStandalone = () =>
  typeof window !== 'undefined' &&
  (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true)

export const canRecord = () => typeof window !== 'undefined' && typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)

export interface VoiceTake {
  /** Arrête et renvoie l'audio. */
  stop: () => Promise<Blob | null>
  cancel: () => void
}

/**
 * Enregistre jusqu'au silence (1,6 s après avoir parlé), ou 60 s au plus.
 * `onAutoStop` est appelé quand l'arrêt vient du silence ou de la limite.
 */
export async function recordVoice(onAutoStop: () => void, opts: { silenceMs?: number; maxMs?: number; onLevel?: (v: number) => void } = {}): Promise<VoiceTake> {
  const rec: Recording = await startRecording()
  const silenceMs = opts.silenceMs ?? 1600
  const maxMs = opts.maxMs ?? 60_000
  let done = false
  let raf = 0
  let ctx: AudioContext | undefined
  const max = window.setTimeout(() => { if (!done) onAutoStop() }, maxMs)
  // Détection du silence (facultative : si l'audio ne peut pas être analysé, on attend le toucher)
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    const stream = rec.stream
    if (AC && stream) {
      ctx = new AC()
      void ctx.resume?.().catch(() => {})
      const src = ctx.createMediaStreamSource(stream)
      const an = ctx.createAnalyser()
      an.fftSize = 1024
      src.connect(an)
      const buf = new Uint8Array(an.fftSize)
      let spoke = false
      let quietSince = 0
      const started = performance.now()
      const tick = () => {
        if (done) return
        an.getByteTimeDomainData(buf)
        let peak = 0
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128))
        const level = peak / 128
        opts.onLevel?.(level)
        const now = performance.now()
        if (level > 0.08) { spoke = true; quietSince = 0 }
        else if (spoke && !quietSince) quietSince = now
        // Rien dit au bout de 8 s, ou un silence après avoir parlé : on envoie
        if ((spoke && quietSince && now - quietSince > silenceMs) || (!spoke && now - started > 8000)) { onAutoStop(); return }
        raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    }
  } catch { /* pas d'analyse : arrêt au toucher */ }
  const end = () => { done = true; cancelAnimationFrame(raf); window.clearTimeout(max); void ctx?.close().catch(() => {}) }
  return {
    stop: async () => {
      end()
      const { blob, durationMs } = await rec.stop()
      return durationMs < 400 || !blob.size ? null : blob
    },
    cancel: () => { end(); rec.cancel() },
  }
}
