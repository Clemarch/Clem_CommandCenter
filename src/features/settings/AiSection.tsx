import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Button, SectionTitle } from '../../ui/primitives'
import { getSyncConfig } from '../../bridge/mailbox'
import { aiStatus } from '../../domain/jarvis/ai'
import { runPendingAndAnnounce } from '../../domain/jarvis/run'

const GUIDE = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/JARVIS.md#5-jarvis-ia-gratuit'

/** Réglages › Jarvis IA : interrupteur, test de la clé Groq côté Worker, compteur du jour. */
export function AiSection() {
  const meta = useLiveQuery(async () => {
    const rows = await db.meta.bulkGet(['aiEnabled', 'aiUsage', 'aiLastError', 'aiPausedUntil', 'syncUrl', 'syncToken', 'aiReadNotes'])
    return {
      enabled: rows[0]?.value !== false,
      usage: rows[1]?.value as { day: string; n: number } | undefined,
      lastError: rows[2]?.value as string | undefined,
      pausedUntil: rows[3]?.value as string | undefined,
      configured: Boolean(rows[4]?.value && rows[5]?.value),
      readNotes: rows[6]?.value !== false,
    }
  }, [], { enabled: true, configured: false, readNotes: true } as { enabled: boolean; configured: boolean; readNotes: boolean; usage?: { day: string; n: number }; lastError?: string; pausedUntil?: string })
  const [status, setStatus] = useState<string>('')
  const [busy, setBusy] = useState(false)
  const today = new Date().toISOString().slice(0, 10)
  const paused = meta.pausedUntil && meta.pausedUntil > new Date().toISOString()

  const test = async () => {
    setBusy(true)
    try {
      const cfg = await getSyncConfig()
      if (!cfg) { setStatus('Configure d’abord la synchro (boîte aux lettres) plus haut.'); return }
      const s = await aiStatus(cfg)
      if (s.ok) {
        await db.meta.put({ key: 'aiPausedUntil', value: '' })
        await db.meta.put({ key: 'aiLastError', value: '' })
        // Les mémos vocaux en attente peuvent maintenant être transcrits puis rangés
        await db.inbox.filter((i) => i.status === 'new' && i.kind === 'audio' && !i.text).modify({ autoTried: false, transcribeTried: false })
        void runPendingAndAnnounce()
      }
      const t = s.today ?? {}
      setStatus(s.ok ? `IA prête · aujourd’hui : ${t.chat ?? 0} phrase(s), ${t.transcribe ?? 0} mémo(s)` : s.message)
    } finally { setBusy(false) }
  }

  return (
    <>
      <SectionTitle>Jarvis IA</SectionTitle>
      <p className="px-1 pb-2 text-[13.5px] leading-snug text-ink-3">
        Quand Jarvis local ne comprend pas, ou qu’une phrase enchaîne plusieurs demandes, une IA gratuite (Groq) prend le relais via ta boîte aux lettres.
        Sûre d’elle, elle agit (avec Annuler) ; sinon elle propose dans l’Inbox. Elle transcrit aussi tes mémos vocaux.
        Pour les commandes, seuls la phrase et les noms de tes listes, suivis, projets et tâches en cours sont envoyés.
        Quand tu poses une question (« comment je prépare le Vietnam ? »), Jarvis y ajoute les objets les plus liés à ta question, et des extraits de notes si tu l’autorises ci-dessous. Groq ne s’entraîne pas sur ces données.
      </p>
      <div className="card space-y-3 p-4">
        <label className="flex items-center justify-between gap-3">
          <span className="text-[14px] text-ink-2">Utiliser Jarvis IA</span>
          <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={meta.enabled} onChange={(e) => db.meta.put({ key: 'aiEnabled', value: e.target.checked })} />
        </label>
        <label className="flex items-center justify-between gap-3">
          <span className="text-[14px] text-ink-2">Pour répondre, l’IA peut lire des extraits de mes notes</span>
          <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={meta.readNotes} onChange={(e) => db.meta.put({ key: 'aiReadNotes', value: e.target.checked })} />
        </label>
        {!meta.configured && <p className="text-[12.5px] text-ink-3">Nécessite la synchro automatique (boîte aux lettres) : rien ne part tant qu’elle n’est pas configurée.</p>}
        <Button className="w-full" disabled={busy} onClick={test}>{busy ? 'Test…' : 'Tester l’IA'}</Button>
        {status && <p className="text-[13.5px] text-ink-2">{status}</p>}
        <p className="text-[12.5px] text-ink-3">
          Utilisée aujourd’hui depuis cet iPhone : <span className="num">{meta.usage?.day === today ? meta.usage.n : 0}</span> fois (limite gratuite : 1 000 par jour).
          {paused && ' En pause après un refus du serveur : « Tester l’IA » la relance.'}
          {meta.lastError && !status && <> Dernier souci : {meta.lastError}.</>}
        </p>
        <a className="block text-[14px] font-semibold text-accent" href={GUIDE} target="_blank" rel="noreferrer">Activer l’IA (2 minutes, gratuit)</a>
      </div>
    </>
  )
}
