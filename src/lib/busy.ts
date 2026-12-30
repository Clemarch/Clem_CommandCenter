/**
 * « Jarvis travaille » (V0.21) : un compteur global des traitements en cours (commande, IA, rangement,
 * contrôles). L'interface affiche une petite pastille tant qu'il y en a un.
 */
type Job = { id: number; label: string }
let jobs: Job[] = []
let seq = 0
const subs = new Set<() => void>()
let snap: readonly Job[] = jobs
const emit = () => { snap = [...jobs]; subs.forEach((f) => f()) }

export const busyStore = {
  subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f) } },
  get: () => snap,
}

/** Exécute `fn` en signalant que Jarvis travaille (« Je range tes captures… »). */
export async function working<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const job = { id: ++seq, label }
  jobs = [...jobs, job]
  emit()
  try { return await fn() } finally {
    jobs = jobs.filter((j) => j.id !== job.id)
    emit()
  }
}
