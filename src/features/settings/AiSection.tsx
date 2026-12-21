import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Button } from '../../ui/primitives'
import { DeepWorkCard } from './DeepWorkCard'
import { AutopilotCard } from './AutopilotCard'
import { getSyncConfig } from '../../bridge/mailbox'
import { aiStatus, claudeCost, statCost, type AiCallStat, type AiEngine, type AiUsageDay } from '../../domain/jarvis/ai'
import { runPendingAndAnnounce, setAiEngine } from '../../domain/jarvis/run'
import { BenchCard } from './BenchCard'
import { MemoryCard } from './MemoryCard'
import { WordRulesCard } from './WordRulesCard'
import { NotifCard } from './NotifCard'
import { MailCard } from './MailCard'

export const AI_GUIDE = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/JARVIS.md#activer-claude-et-la-dict%C3%A9e-une-fois'

/** Réglages › Jarvis IA : interrupteur, test de la clé Groq côté Worker, compteur du jour. */
export function AiSection() {
  const engine = useLiveQuery(async () => (((await db.meta.get('aiEngine'))?.value as string | undefined) === 'sonnet' ? 'sonnet' : 'auto') as AiEngine, [], 'auto' as AiEngine)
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
  const [usage, setUsage] = useState<{ today: Record<string, number>; days: AiUsageDay[]; claude?: boolean; calls?: AiCallStat[] } | null>(null)
  // Compteur d'usage de l'IA (V0.17) : relu à chaque ouverture des Réglages
  useEffect(() => {
    if (!meta.configured) return
    let live = true
    void getSyncConfig().then((cfg) => cfg && aiStatus(cfg)).then((s) => { if (live && s?.ok) setUsage({ today: s.today ?? {}, days: s.days ?? [], claude: s.claude, calls: s.calls }) })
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
      if (s.ok) setUsage({ today: t, days: s.days ?? [], claude: s.claude, calls: s.calls })
      setStatus(s.ok ? `${s.message} · aujourd’hui : ${(t.sonnet ?? 0) + (t.haiku ?? 0)} demande(s), ${t.transcribe ?? 0} mémo(s)` : s.message)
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
            {([['auto', 'Auto (recommandé)'], ['sonnet', 'Sonnet toujours']] as const).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={engine === k} onClick={() => void setAiEngine(k)}>{l}</button>
            ))}
          </div>
          <p className="mt-1.5 text-[12.5px] text-ink-3">{engine === 'auto' ? 'Claude Haiku 5.5 pour presque tout (rapide, moins d’un centime pour 10 demandes) : tâches, captures, e-mails, rangement, mise en forme, synthèses courtes. Sonnet 5.5 ne prend le relais que pour planifier ou replanifier, découper un projet, arbitrer, un long document joint, trois demandes ou plus dans une phrase, ou quand Haiku ne trouve rien.' : 'Claude Sonnet 5.5 pour tout : le plus fiable, environ 1,5 centime par demande.'}{usage && !usage.claude ? ' Clé Claude absente du Worker : ajoute le secret ANTHROPIC_KEY (voir le guide).' : ''}</p>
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
        <div className="border-t border-line pt-3"><AutopilotCard /></div>
        <div className="border-t border-line pt-3"><DeepWorkCard /></div>
        {!meta.configured && <p className="text-[12.5px] text-ink-3">Nécessite la synchro automatique (boîte aux lettres) : rien ne part tant qu’elle n’est pas configurée.</p>}
        <Button className="w-full" disabled={busy} onClick={test}>{busy ? 'Test…' : 'Tester l’IA'}</Button>
        {status && <p className="text-[13.5px] text-ink-2">{status}</p>}
        {usage && <UsageCard usage={usage} />}
        <div className="border-t border-line pt-3"><NotifCard /></div>
        <div className="border-t border-line pt-3"><MailCard /></div>
        <div className="border-t border-line pt-3"><MemoryCard /></div>
        <div className="border-t border-line pt-3"><WordRulesCard /></div>
        <div className="border-t border-line pt-3"><BenchCard /></div>
        <p className="text-[12.5px] text-ink-3">
          Utilisée aujourd’hui depuis cet iPhone : <span className="num">{meta.usage?.day === today ? meta.usage.n : 0}</span> fois.
          {paused && ' En pause après un refus du serveur : « Tester l’IA » la relance.'}
          {meta.lastError && !status && <> Dernier souci : {meta.lastError}.</>}
        </p>
      </div>
    </>
  )
}

const KINDS: Array<[string, string]> = [['haiku', 'Haiku'], ['sonnet', 'Sonnet'], ['escalade', 'passages à Sonnet'], ['search', 'recherches web'], ['transcribe', 'mémos'], ['vision', 'photos']]
const isTokens = (k: string) => /^(in|out|cache):/.test(k) || k === 'web_search'
const FEATURE: Record<string, string> = { commande: 'Commandes', question: 'Questions', briefing: 'Briefings', notes: 'Mise en forme', synthese: 'Synthèses de notes', coherence: 'Contrôle des notes', 'recherche-notes': 'Recherche dans les notes', liens: 'Liens entre notes', site: 'Recherche web', 'taches-note': 'Tâches tirées d’une note', photo: 'Photos partagées', banc: 'Banc d’essai', 'reponse-mail': 'Réponses aux e-mails', 'mail-jarvis': 'E-mails envoyés à Jarvis', partage: 'Partages et liens', 'titre-note': 'Titres des notes', doublons: 'Tâches en double', hygiene: 'Hygiène des données', carnet: 'Carnets mis au propre', autre: 'Autres' }
const usd = (n: number) => (n < 0.01 ? '< 0,01 $' : `${n.toFixed(2).replace('.', ',')} $`)

/** Usage de Claude compté par la boîte aux lettres : aujourd'hui, 14 jours, et le détail par fonction (30 jours). */
function UsageCard({ usage }: { usage: { today: Record<string, number>; days: AiUsageDay[]; claude?: boolean; calls?: AiCallStat[] } }) {
  const counted = (k: string) => !isTokens(k) && k !== 'claude-erreur' && k !== 'escalade'
  const byDay = new Map<string, number>()
  for (const d of usage.days) if (counted(d.kind)) byDay.set(d.day, (byDay.get(d.day) ?? 0) + d.n)
  const days = Array.from({ length: 14 }, (_, i) => new Date(Date.now() - (13 - i) * 864e5).toISOString().slice(0, 10))
  const max = Math.max(10, ...days.map((d) => byDay.get(d) ?? 0))
  const month = usage.days.filter((d) => counted(d.kind)).reduce((a, d) => a + d.n, 0)
  const today = KINDS.map(([k, l]) => [usage.today[k] ?? 0, l] as const).filter(([n]) => n > 0)
  const d0 = new Date().toISOString().slice(0, 10)
  const fmt = (n: number) => (n < 0.01 ? 'moins d’un centime' : `${n.toFixed(2).replace('.', ',')} $`)
  // Annulations : part des actions de l'IA défaites ensuite (« Annuler », « Pas ça »)
  const undo = useLiveQuery(async () => {
    const j = ((await db.meta.get('jarvisJournal'))?.value as Array<{ ai?: boolean; kind: string; ok: boolean; undoneAt?: string }> | undefined) ?? []
    const done = j.filter((e) => e.ai && e.kind === 'command' && e.ok)
    return done.length ? { n: done.length, undone: done.filter((e) => e.undoneAt).length } : null
  }, [], null)
  // Une ligne par fonction : appels, part de Sonnet, passages à Sonnet, temps moyen, coût
  const rows = new Map<string, { n: number; sonnet: number; esc: number; err: number; ms: number; cost: number }>()
  for (const c of usage.calls ?? []) {
    const r = rows.get(c.feature) ?? { n: 0, sonnet: 0, esc: 0, err: 0, ms: 0, cost: 0 }
    r.ms = (r.ms * r.n + c.ms * c.n) / Math.max(1, r.n + c.n)
    r.n += c.n; r.esc += c.esc; r.err += c.err; r.cost += statCost(c)
    if (c.model.includes('sonnet')) r.sonnet += c.n
    rows.set(c.feature, r)
  }
  const list = [...rows.entries()].sort((a, b) => b[1].cost - a[1].cost)
  return (
    <div className="rounded-xl bg-bg-3 p-3">
      <div className="flex items-baseline justify-between">
        <span className="text-[14px] font-semibold">Usage de l’IA</span>
        <span className="num text-[12.5px] text-ink-3">{usage.calls?.length ? list.reduce((a, [, r]) => a + r.n, 0) : month} appels sur 30 jours</span>
      </div>
      <p className="num mt-0.5 text-[13px] text-ink-2">Aujourd’hui : {today.length ? today.map(([n, l]) => `${n} ${l}`).join(' · ') : 'rien encore'}</p>
      {usage.claude && <p className="num mt-0.5 text-[13px] text-ink-2">Coût Claude estimé : {fmt(claudeCost(usage.days, d0))} aujourd’hui · {fmt(usage.calls?.length ? list.reduce((a, [, r]) => a + r.cost, 0) : claudeCost(usage.days))} sur 30 jours</p>}
      {undo && <p className="num mt-0.5 text-[13px] text-ink-2">Actions de l’IA annulées ensuite : {undo.undone} sur {undo.n} ({Math.round((100 * undo.undone) / undo.n)} %)</p>}
      <div className="mt-2 flex h-10 items-end gap-[3px]" aria-label="Appels à l’IA, 14 derniers jours">
        {days.map((d, i) => { const n = byDay.get(d) ?? 0; return <div key={d} title={`${d} : ${n}`} className={`flex-1 rounded-sm ${i === 13 ? 'bg-accent' : 'bg-accent/45'}`} style={{ height: `${n ? Math.max(8, (n / max) * 100) : 4}%`, opacity: n ? 1 : 0.35 }} /> })}
      </div>
      {list.length > 0 && (
        <table className="num mt-3 w-full text-left text-[12.5px]">
          <thead className="text-ink-3"><tr><th className="font-normal">Par fonction (30 j)</th><th className="whitespace-nowrap pl-2 font-normal text-right">Appels</th><th className="whitespace-nowrap pl-2 font-normal text-right">Sonnet</th><th className="whitespace-nowrap pl-2 font-normal text-right">Temps</th><th className="whitespace-nowrap pl-2 font-normal text-right">Coût</th></tr></thead>
          <tbody>
            {list.map(([f, r]) => (
              <tr key={f} className="border-t border-line">
                <td className="py-1.5 pr-2">{FEATURE[f] ?? f}{r.err ? <span className="text-ink-3"> · {r.err} échec{r.err > 1 ? 's' : ''}</span> : null}</td>
                <td className="pl-2 text-right">{r.n}</td>
                <td className="whitespace-nowrap pl-2 text-right" title={`${r.esc} passage(s) de Haiku à Sonnet`}>{Math.round((100 * r.sonnet) / Math.max(1, r.n))} %{r.esc ? ` ${r.esc}↑` : ''}</td>
                <td className="whitespace-nowrap pl-2 text-right">{(r.ms / 1000).toFixed(1).replace('.', ',')} s</td>
                <td className="whitespace-nowrap pl-2 text-right">{usd(r.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mt-1.5 text-[12px] text-ink-3">« ↑ » : demandes où Haiku a échoué ou hésité et où Sonnet a repris. Claude est facturé à l’usage sur ta console Anthropic : l’estimation vient des jetons comptés par la boîte aux lettres, la facture fait foi.</p>
    </div>
  )
}
