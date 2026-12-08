import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Button } from '../../ui/primitives'
import { DeepWorkCard } from './DeepWorkCard'
import { getSyncConfig } from '../../bridge/mailbox'
import { aiStatus, claudeCost, type AiEngine, type AiUsageDay } from '../../domain/jarvis/ai'
import { runPendingAndAnnounce, setAiEngine } from '../../domain/jarvis/run'
import { BenchCard } from './BenchCard'
import { MemoryCard } from './MemoryCard'
import { NotifCard } from './NotifCard'

export const AI_GUIDE = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/JARVIS.md#5-jarvis-ia-gratuit'

/** Réglages › Jarvis IA : interrupteur, test de la clé Groq côté Worker, compteur du jour. */
export function AiSection() {
  const engine = useLiveQuery(async () => ((await db.meta.get('aiEngine'))?.value as AiEngine | undefined) ?? 'claude', [], 'claude' as AiEngine)
  const autonomy = useLiveQuery(async () => ((await db.meta.get('jarvisAutonomy'))?.value as string | undefined) ?? 'balanced', [], 'balanced')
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
  const [usage, setUsage] = useState<{ today: Record<string, number>; days: AiUsageDay[]; claude?: boolean } | null>(null)
  // Compteur d'usage Groq (V0.17) : relu à chaque ouverture des Réglages
  useEffect(() => {
    if (!meta.configured) return
    let live = true
    void getSyncConfig().then((cfg) => cfg && aiStatus(cfg)).then((s) => { if (live && s?.ok) setUsage({ today: s.today ?? {}, days: s.days ?? [], claude: s.claude }) })
    return () => { live = false }
  }, [meta.configured])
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
      if (s.ok) setUsage({ today: t, days: s.days ?? [], claude: s.claude })
      setStatus(s.ok ? `${s.message} · aujourd’hui : ${(t.chat ?? 0) + (t.sonnet ?? 0) + (t.haiku ?? 0)} phrase(s), ${t.transcribe ?? 0} mémo(s)${s.claude ? '' : ' · clé Claude absente : Groq gratuit en attendant'}` : s.message)
    } finally { setBusy(false) }
  }

  return (
    <>
      <div className="card space-y-3 p-4">
        <label className="flex items-center justify-between gap-3">
          <span className="text-[14px] text-ink-2">Jarvis IA quand Jarvis local ne suffit pas</span>
          <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={meta.enabled} onChange={(e) => db.meta.put({ key: 'aiEnabled', value: e.target.checked })} />
        </label>
        <label className="flex items-center justify-between gap-3">
          <span className="text-[14px] text-ink-2">Pour répondre, l’IA peut lire des extraits de mes notes</span>
          <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={meta.readNotes} onChange={(e) => db.meta.put({ key: 'aiReadNotes', value: e.target.checked })} />
        </label>
        <div>
          <div className="mb-1.5 text-[14px] text-ink-2">Modèle</div>
          <div className="segmented" role="radiogroup" aria-label="Modèle de Jarvis">
            {([['claude', 'Sonnet 5.5'], ['auto', 'Auto'], ['groq', 'Gratuit']] as const).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={engine === k} onClick={() => void setAiEngine(k)}>{l}</button>
            ))}
          </div>
          <p className="mt-1.5 text-[12.5px] text-ink-3">{engine === 'claude' ? 'Claude Sonnet 5.5 pour tout : le plus fiable, lit tes PDF. Payant à l’usage (clé Anthropic dans la boîte aux lettres).' : engine === 'auto' ? 'Claude Haiku 5.5 pour les phrases simples, Sonnet 5.5 pour les gros chantiers (rangement, notes, PDF) ; si Haiku hésite, Sonnet reprend. Environ 5 fois moins cher.' : 'Groq (GPT-OSS 120B), gratuit : correct pour les phrases simples, moins fiable sur les longues consignes.'}{engine !== 'groq' && usage && !usage.claude ? ' Clé Claude absente du Worker : Groq répond en attendant (voir docs/JARVIS.md).' : ''}</p>
        </div>
        <div>
          <div className="mb-1.5 text-[14px] text-ink-2">Autonomie de Jarvis</div>
          <div className="segmented" role="radiogroup" aria-label="Autonomie de Jarvis">
            {([['suggest', 'Propose'], ['balanced', 'Équilibré'], ['auto', 'Autonome']] as const).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={autonomy === k} onClick={() => void db.meta.put({ key: 'jarvisAutonomy', value: k })}>{l}</button>
            ))}
          </div>
          <p className="mt-1.5 text-[12.5px] text-ink-3">{autonomy === 'suggest' ? 'L’IA propose toujours, tu valides d’un toucher. Les commandes claires (« supprime », « c’est fait ») restent immédiates, avec Annuler.' : autonomy === 'auto' ? 'L’IA agit dès qu’elle est assez sûre, sans te demander, même pour plusieurs suppressions. Tout reste annulable depuis la conversation.' : 'L’IA agit quand elle est sûre, te propose deux lectures ou te pose une question sinon. Plusieurs suppressions sont confirmées.'}</p>
        </div>
        <div className="border-t border-line pt-3"><DeepWorkCard /></div>
        {!meta.configured && <p className="text-[12.5px] text-ink-3">Nécessite la synchro automatique (boîte aux lettres) : rien ne part tant qu’elle n’est pas configurée.</p>}
        <Button className="w-full" disabled={busy} onClick={test}>{busy ? 'Test…' : 'Tester l’IA'}</Button>
        {status && <p className="text-[13.5px] text-ink-2">{status}</p>}
        {usage && <UsageCard usage={usage} />}
        <div className="border-t border-line pt-3"><NotifCard /></div>
        <div className="border-t border-line pt-3"><MemoryCard /></div>
        <div className="border-t border-line pt-3"><BenchCard /></div>
        <p className="text-[12.5px] text-ink-3">
          Utilisée aujourd’hui depuis cet iPhone : <span className="num">{meta.usage?.day === today ? meta.usage.n : 0}</span> fois{engine === 'groq' ? ' (limite gratuite : 1 000 par jour)' : ''}.
          {paused && ' En pause après un refus du serveur : « Tester l’IA » la relance.'}
          {meta.lastError && !status && <> Dernier souci : {meta.lastError}.</>}
        </p>
      </div>
    </>
  )
}

const KINDS: Array<[string, string]> = [['sonnet', 'Sonnet'], ['haiku', 'Haiku'], ['chat', 'Groq'], ['pdf', 'PDF'], ['search', 'recherches web'], ['transcribe', 'mémos'], ['vision', 'images']]
const isTokens = (k: string) => /^(in|out|cache):/.test(k)

/** Usage de l'IA Groq compté par la boîte aux lettres : aujourd'hui par type, et les 14 derniers jours. */
function UsageCard({ usage }: { usage: { today: Record<string, number>; days: AiUsageDay[]; claude?: boolean } }) {
  const byDay = new Map<string, number>()
  for (const d of usage.days) if (!isTokens(d.kind) && d.kind !== 'claude-erreur') byDay.set(d.day, (byDay.get(d.day) ?? 0) + d.n)
  const days = Array.from({ length: 14 }, (_, i) => new Date(Date.now() - (13 - i) * 864e5).toISOString().slice(0, 10))
  const max = Math.max(10, ...days.map((d) => byDay.get(d) ?? 0))
  const month = usage.days.filter((d) => !isTokens(d.kind) && d.kind !== 'claude-erreur').reduce((a, d) => a + d.n, 0)
  const today = KINDS.map(([k, l]) => [usage.today[k] ?? 0, l] as const).filter(([n]) => n > 0)
  const d0 = new Date().toISOString().slice(0, 10)
  const costToday = claudeCost(usage.days, d0)
  const cost30 = claudeCost(usage.days)
  const fmt = (usd: number) => (usd < 0.01 ? 'moins d’un centime' : `${usd.toFixed(2).replace('.', ',')} $`)
  return (
    <div className="rounded-xl bg-bg-3 p-3">
      <div className="flex items-baseline justify-between">
        <span className="text-[14px] font-semibold">Usage de l’IA</span>
        <span className="num text-[12.5px] text-ink-3">{month} sur 30 jours</span>
      </div>
      <p className="num mt-0.5 text-[13px] text-ink-2">Aujourd’hui : {today.length ? today.map(([n, l]) => `${n} ${l}`).join(' · ') : 'rien encore'}</p>
      {usage.claude && <p className="num mt-0.5 text-[13px] text-ink-2">Coût Claude estimé : {fmt(costToday)} aujourd’hui · {fmt(cost30)} sur 30 jours</p>}
      <div className="mt-2 flex h-10 items-end gap-[3px]" aria-label="Appels à l’IA, 14 derniers jours">
        {days.map((d, i) => { const n = byDay.get(d) ?? 0; return <div key={d} title={`${d} : ${n}`} className={`flex-1 rounded-sm ${i === 13 ? 'bg-accent' : 'bg-accent/45'}`} style={{ height: `${n ? Math.max(8, (n / max) * 100) : 4}%`, opacity: n ? 1 : 0.35 }} /> })}
      </div>
      <p className="mt-1.5 text-[12px] text-ink-3">Groq (gratuit) limite chaque modèle à environ 1 000 phrases par jour. Claude est facturé à l’usage sur ta console Anthropic : l’estimation ici vient des jetons comptés par la boîte aux lettres, la facture fait foi.</p>
    </div>
  )
}

