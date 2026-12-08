/** Réglages › Jarvis › Banc d'essai (V0.23) : rejoue des phrases connues avec un modèle et donne un score. */
import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Button } from '../../ui/primitives'
import type { AiEngine } from '../../domain/jarvis/ai'
import { BASE_CASES, benchCost, casesFromHistory, getMyCases, runBench, saveMyCases, type BenchCase, type BenchRun } from '../../domain/jarvis/bench'

const NAMES: Record<string, string> = { auto: 'Auto (Haiku puis Sonnet)', sonnet: 'Sonnet toujours', claude: 'Sonnet 5.5', groq: 'Groq' }
const dollars = (n: number) => (n < 0.01 ? 'moins d’un centime' : `≈ ${n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`)

export function BenchCard() {
  const mine = useLiveQuery(async () => ((await db.meta.get('benchMine'))?.value as BenchCase[] | undefined) ?? [], [], [] as BenchCase[])
  const runs = useLiveQuery(async () => ((await db.meta.get('benchRuns'))?.value as BenchRun[] | undefined) ?? [], [], [] as BenchRun[])
  const [busy, setBusy] = useState<AiEngine | null>(null)
  const [progress, setProgress] = useState('')
  const [msg, setMsg] = useState('')
  const total = BASE_CASES.length + mine.length
  // Environ la moitié des cas de base passent par l'IA (le reste est compris sur l'appareil), tous les tiens
  const aiCases = Math.round(BASE_CASES.length / 2) + mine.length

  const collect = async () => {
    const found = await casesFromHistory(50)
    const known = new Set((await getMyCases()).map((c) => c.said.toLowerCase()))
    const added = found.filter((c) => !known.has(c.said.toLowerCase()))
    await saveMyCases([...(await getMyCases()), ...added])
    setMsg(added.length ? `${added.length} phrase(s) ajoutée(s) depuis ta conversation.` : 'Rien de nouveau : il faut des demandes réussies, ni annulées ni corrigées.')
  }
  const run = async (engine: AiEngine) => {
    setBusy(engine); setMsg('')
    try { await runBench(engine, (d, t) => setProgress(`${d}/${t}`)) } finally { setBusy(null); setProgress('') }
  }
  const last = runs[0]

  return (
    <div>
      <div className="text-[14px] font-semibold">Banc d’essai</div>
      <p className="mt-0.5 text-[12.5px] text-ink-3">
        Rejoue {total} phrases « à blanc » (rien n’est créé) et vérifie que Jarvis comprend ce qu’il faut faire{mine.length ? ` : ${BASE_CASES.length} de base et ${mine.length} des tiennes` : ''}.
      </p>
      <div className="mt-2 grid grid-cols-1 gap-2">
        {(['auto', 'sonnet'] as AiEngine[]).map((e) => (
          <Button key={e} className="w-full justify-between" disabled={busy !== null} onClick={() => void run(e)}>
            <span>{busy === e ? `Essai en cours… ${progress}` : `Tester ${NAMES[e]}`}</span>
            <span className="text-[12.5px] text-ink-3">{dollars(benchCost(e, aiCases))}</span>
          </Button>
        ))}
        <Button variant="ghost" className="w-full" disabled={busy !== null} onClick={() => void collect()}>Ajouter mes phrases réussies</Button>
        {mine.length > 0 && <button className="text-left text-[12.5px] text-ink-3 underline" onClick={() => void saveMyCases([])}>Retirer mes {mine.length} phrase(s)</button>}
      </div>
      {msg && <p className="mt-2 text-[13px] text-ink-2">{msg}</p>}
      {last && (
        <div className="mt-3 rounded-xl bg-bg-2 p-3">
          <div className="text-[14px] font-semibold">
            {NAMES[last.engine]} : {last.passed}/{last.total} ({Math.round((100 * last.passed) / Math.max(1, last.total))} %)
          </div>
          <div className="text-[12.5px] text-ink-3">{new Date(last.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} · {Math.round(last.ms / 1000)} s · {last.byAi} via l’IA</div>
          {last.failures.length > 0 && (
            <ul className="mt-2 space-y-1.5">
              {last.failures.slice(0, 12).map((f) => (
                <li key={f.said} className="text-[13px]">
                  <span className="font-medium">« {f.said} »</span>
                  <span className="text-ink-3"> attendu {f.expected.join(' + ')}, obtenu {f.got.join(' + ')}</span>
                </li>
              ))}
            </ul>
          )}
          {runs.length > 1 && (
            <div className="mt-2 text-[12.5px] text-ink-3">Avant : {runs.slice(1).map((r) => `${NAMES[r.engine]} ${r.passed}/${r.total}`).join(' · ')}</div>
          )}
        </div>
      )}
    </div>
  )
}
