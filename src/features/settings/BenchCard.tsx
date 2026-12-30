/** Réglages › État et coûts › Banc d'essai : rejoue des demandes et des entrées connues, et dit ce que Jarvis comprend. */
import { useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Button } from '../../ui/primitives'
import type { AiEngine } from '../../domain/jarvis/ai'
import { benchCost, getBenchRuns, getMyCases, removeMyCase, runBench, type BenchCase, type BenchRun, type Tally } from '../../domain/jarvis/bench'

const NAMES: Record<string, string> = { auto: 'Auto (Haiku puis Sonnet)', sonnet: 'Sonnet toujours' }
/** Cas du jeu de base (32 phrases, 38 entrées), et ceux que l'IA lit. */
const BASE = 70
const BASE_AI = 58
const dollars = (n: number) => `≈ ${Math.max(0.01, n).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`
const rate = (t: Tally) => (t.n ? `${Math.round((100 * t.ok) / t.n)} %` : '–')
const secs = (ms: number) => `${(ms / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s`
const all = (r: BenchRun): Tally => ({ n: r.phrases.n + r.entries.n + r.mine.n, ok: r.phrases.ok + r.entries.ok + r.mine.ok })
const TECH: Record<string, string> = { network: 'connexion coupée', timeout: 'IA trop lente', server: 'panne du service', refused: 'accès refusé ou quota atteint', bug: 'erreur de l’app' }

export function BenchCard() {
  const mine = useLiveQuery(getMyCases, [], [] as BenchCase[])
  const runs = useLiveQuery(getBenchRuns, [], [] as BenchRun[])
  const [busy, setBusy] = useState<AiEngine | null>(null)
  const [progress, setProgress] = useState('')
  const [msg, setMsg] = useState('')
  const [showMine, setShowMine] = useState(false)
  const stop = useRef<AbortController | null>(null)

  const run = async (engine: AiEngine) => {
    setBusy(engine); setMsg(''); setProgress('')
    stop.current = new AbortController()
    // L'écran reste allumé : un iPhone verrouillé couperait l'essai
    const lock = await (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request('screen').catch(() => null)
    try { await runBench({ engine, signal: stop.current.signal, onProgress: (d, t) => setProgress(`${d}/${t}`) }) } catch (e) { setMsg(`L’essai s’est arrêté : ${e instanceof Error ? e.message : 'erreur'}`) } finally { void lock?.release().catch(() => {}); setBusy(null) }
  }
  const last = runs[0]
  const missed = Object.entries(last?.technical ?? {})

  return (
    <div>
      <p className="text-[12.5px] text-ink-3">
        {BASE} demandes et entrées inventées, toujours les mêmes{mine.length ? `, et ${mine.length} des tiennes` : ''}. Rien n’est créé dans ton Cockpit. Garde l’app ouverte pendant l’essai.
      </p>
      <div className="mt-2 grid grid-cols-1 gap-2">
        {(['auto', 'sonnet'] as AiEngine[]).map((e) => (
          <Button key={e} className="w-full justify-between" disabled={busy !== null} onClick={() => void run(e)}>
            <span>{busy === e ? `Essai en cours… ${progress}` : `Tester ${NAMES[e]}`}</span>
            <span className="text-[12.5px] text-ink-3">{dollars(benchCost(e, BASE_AI + mine.length))}</span>
          </Button>
        ))}
        {busy && <Button variant="ghost" className="w-full" onClick={() => stop.current?.abort()}>Arrêter</Button>}
      </div>
      {msg && <p className="mt-2 text-[13px] text-ink-2" role="status">{msg}</p>}
      {last && (
        <div className="mt-3 rounded-xl bg-bg-2 p-3" aria-label="Dernier essai">
          <div className="text-[14px] font-semibold">{NAMES[last.engine]} : {rate(all(last))} de bonnes actions</div>
          <div className="text-[12.5px] text-ink-3">{new Date(last.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}{last.stopped === 'user' ? ' · arrêté avant la fin' : last.stopped ? ' · arrêté : accès refusé ou quota atteint' : ''}</div>
          <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-[13px]">
            {([['Demandes', last.phrases], ['Liens, captures, recos, notes', last.entries], ['Tes exemples', last.mine], ['Détails justes (date, lieu, projet…)', last.details]] as Array<[string, Tally]>).filter(([, t]) => t.n).map(([k, t]) => (
              <div key={k} className="contents"><dt className="text-ink-2">{k}</dt><dd className="text-right font-semibold tabular-nums">{rate(t)} <span className="font-normal text-ink-3">{t.ok}/{t.n}</span></dd></div>
            ))}
            {last.byAi > 0 && <div className="contents"><dt className="text-ink-2">Réponse de l’IA, le plus souvent</dt><dd className="text-right font-semibold tabular-nums">{secs(last.p50)} <span className="font-normal text-ink-3">9 sur 10 : {secs(last.p90)}</span></dd></div>}
          </dl>
          {missed.length > 0 && <p className="mt-2 text-[12.5px] text-ink-3">Non comptés : {missed.map(([k, n]) => `${n} (${TECH[k] ?? k})`).join(', ')}.</p>}
          {last.failures.length > 0 && (
            <details className="mt-2">
              <summary className="tap text-[13px] font-semibold text-accent">Voir ce qui ne va pas ({last.failures.length})</summary>
              <ul className="mt-1 space-y-2">
                {last.failures.map((f, i) => (
                  <li key={i} className="text-[13px] leading-snug [overflow-wrap:anywhere]">
                    <span className="font-medium">« {f.said} »</span>
                    <span className="block text-ink-3">{f.why === 'details' ? `À revoir : ${f.wrong?.join(', ')}. ` : ''}Attendu : {f.expected}. Obtenu : {f.got || 'rien'}.</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {runs.length > 1 && <div className="mt-2 text-[12.5px] text-ink-3">Avant : {runs.slice(1).map((r) => `${r.engine === 'sonnet' ? 'Sonnet' : 'Auto'} ${rate(all(r))}`).join(' · ')}</div>}
        </div>
      )}
      <p className="mt-3 text-[12.5px] text-ink-3">« Garder comme exemple », sous une réponse de Jarvis ou une proposition de l’Inbox, ajoute un cas réel. Tes exemples restent sur cet appareil ; l’essai les envoie à l’IA comme la première fois.</p>
      {mine.length > 0 && <button className="tap text-[13px] font-semibold text-accent" onClick={() => setShowMine((x) => !x)} aria-expanded={showMine}>{showMine ? 'Masquer mes exemples' : `Voir mes exemples (${mine.length})`}</button>}
      {showMine && (
        <ul className="mt-1 space-y-1">
          {mine.map((c) => (
            <li key={c.id} className="flex items-center gap-2 text-[13px]">
              <span className="min-w-0 flex-1 wrap-anywhere">{c.said}</span>
              <button className="tap shrink-0 text-ink-3" aria-label={`Retirer l’exemple « ${c.said.slice(0, 60)} »`} onClick={() => void removeMyCase(c.id)}>Retirer</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
