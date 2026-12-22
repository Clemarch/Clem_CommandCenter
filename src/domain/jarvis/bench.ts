/**
 * Banc d'essai de Jarvis (V0.23) : des phrases et ce qu'elles doivent déclencher, rejouées « à blanc »
 * (rien n'est exécuté) avec le modèle choisi, pour mesurer sa fiabilité et comparer Auto (Haiku puis Sonnet) et Sonnet toujours.
 * Deux sources : un jeu de base, et tes propres phrases réussies tirées de la conversation.
 */
import { getMeta, setMeta } from '../actions'
import { nowIso } from '../../lib/ids'
import { askAi, type AiEndpoint, type AiEngine } from './ai'
import { isQuestionFor } from './answer'
import { plainCommand } from './gate'
import { getJournal } from './journal'
import { parseRemember } from './memory'
import { parseCommand, stripWake } from './parse'
import { aiEndpoint, buildCtx, shortReply } from './run'

export interface BenchCase { said: string; expect: string[]; mine?: boolean }
export interface BenchFailure { said: string; expected: string[]; got: string[] }
export interface BenchRun { at: string; engine: AiEngine; total: number; passed: number; byAi: number; failures: BenchFailure[]; ms: number }

/** Jeu de base : ce qui ne dépend pas de tes données. « short » = réponse courte, « question » = une question, « none » = ne rien créer. */
export const BASE_CASES: BenchCase[] = [
  { said: 'ok', expect: ['short'] },
  { said: 'merci Jarvis', expect: ['short'] },
  { said: 'non laisse tomber', expect: ['short'] },
  { said: 'la 2', expect: ['short'] },
  { said: 'qu’est-ce que j’ai demain ?', expect: ['question'] },
  { said: 'qu’est-ce qui est en retard ?', expect: ['question'] },
  { said: 'appeler le garage demain à 10h', expect: ['task'] },
  { said: 'rappelle-moi de payer les impôts avant le 15, c’est important', expect: ['task'] },
  { said: 'ajoute du lait et des œufs aux courses', expect: ['listAdd'] },
  { said: 'organise ma journée', expect: ['planDay'] },
  { said: 'replanifie, j’ai eu un imprévu', expect: ['replan'] },
  { said: 'protège mes matinées de 9h à 11h30 en semaine', expect: ['deepWork'] },
  { said: 'retiens que je préfère être relancé le matin', expect: ['remember'] },
  { said: 'note pour le voyage : prendre l’adaptateur électrique et la crème solaire', expect: ['note'] },
  { said: 'dîner chez Paul samedi à 20h', expect: ['event'] },
  { said: 'crée un projet Rénovation salle de bain', expect: ['project'] },
  { said: 'rappelle-moi d’appeler maman ce soir et ajoute du pain aux courses', expect: ['task', 'listAdd'] },
  { said: 'il faudrait que je pense à réserver le restaurant pour l’anniversaire de Léa vendredi, assez urgent', expect: ['task'] },
  { said: 'j’ai fait 30 minutes de sport', expect: ['increment'] },
  { said: 'fais-moi le bilan', expect: ['digest'] },
  // V0.55 : comprendre toute la phrase (vérifier n'est pas refaire, une condition ou une exception compte)
  { said: 'tu as bien pris en compte la dernière version de mon carnet', expect: ['question'] },
  { said: 'pourquoi tu as créé cette tâche ?', expect: ['question'] },
  { said: 'que faire si on rate le bus ?', expect: ['question'] },
  { said: 'il faut réserver un hôtel à Pakbeng pour le 26', expect: ['task'] },
  { said: 'mets du lait dans les courses mais pas de beurre', expect: ['listAdd'] },
  { said: 'ajoute dans les courses ce qu’il faut pour un pad thaï pour deux', expect: ['listAdd'] },
  { said: 'crée un projet Dessin avec une première tâche pour commencer', expect: ['project', 'task'] },
  { said: 'rappelle-moi la veille du 5 janvier de préparer mon sac', expect: ['task'] },
]

const set = (a: string[]) => [...new Set(a)].sort().join('+')

/** Ce que Jarvis ferait de la phrase, sans rien exécuter : réponse courte, question, commande locale ou plan de l'IA. */
export async function dryRun(said: string, ep: AiEndpoint | null, now: Date = new Date()): Promise<{ kinds: string[]; ai: boolean }> {
  if (shortReply(said) !== null) return { kinds: ['short'], ai: false }
  if (await isQuestionFor(said, now)) return { kinds: ['question'], ai: false }
  const clean = stripWake(said)
  if (/^(?:fais(?:[- ]moi)? )?(?:le |mon )?(?:bilan|digest)\b/i.test(clean)) return { kinds: ['digest'], ai: false }
  if (parseRemember(clean)) return { kinds: ['remember'], ai: false }
  const ctx = await buildCtx(now)
  const local = parseCommand(clean, ctx, now)
  if (local && local.kind !== 'task' && (!ep || plainCommand(clean, local))) return { kinds: [local.kind === 'batch' ? 'batch' : local.kind], ai: false }
  if (!ep) return { kinds: local ? [local.kind] : ['none'], ai: false }
  const plan = await askAi(ep, clean, ctx, now)
  const kinds = plan.commands.flatMap((c) => (c.kind === 'batch' ? c.commands.map((x) => x.kind) : [c.kind]))
  return { kinds: kinds.length ? kinds : local ? [local.kind] : ['none'], ai: true }
}

/** Tes phrases réussies (ni annulées, ni « Pas ça »), avec ce qu'elles ont fait : les cas les plus parlants. */
export async function casesFromHistory(max = 50): Promise<BenchCase[]> {
  const j = await getJournal()
  const seen = new Set<string>()
  const out: BenchCase[] = []
  for (const e of [...j].reverse()) {
    if (!e.ok || e.undoneAt || !e.kinds?.length || e.source === 'auto' || e.focus?.length) continue
    const said = e.said.trim()
    if (said.length < 4 || said.length > 300 || seen.has(said.toLowerCase()) || shortReply(said) !== null) continue
    seen.add(said.toLowerCase())
    out.push({ said, expect: e.kinds, mine: true })
    if (out.length >= max) break
  }
  return out
}

export async function getMyCases(): Promise<BenchCase[]> { return (await getMeta<BenchCase[]>('benchMine')) ?? [] }
export async function saveMyCases(c: BenchCase[]): Promise<void> { await setMeta('benchMine', c.slice(0, 80)) }
export async function getBenchRuns(): Promise<BenchRun[]> { return (await getMeta<BenchRun[]>('benchRuns')) ?? [] }

/** Rejoue tous les cas avec un moteur, garde le score (5 derniers passages). */
export async function runBench(engine: AiEngine, onProgress?: (done: number, total: number) => void): Promise<BenchRun> {
  const cases = [...BASE_CASES, ...(await getMyCases())]
  const base = await aiEndpoint()
  const ep = base ? { ...base, engine } : null
  const t0 = Date.now()
  const failures: BenchFailure[] = []
  let passed = 0, byAi = 0
  for (const [i, c] of cases.entries()) {
    let got: string[]
    try { const r = await dryRun(c.said, ep); got = r.kinds; if (r.ai) byAi++ } catch (e) { got = [`erreur : ${e instanceof Error ? e.message : 'IA'}`] }
    if (set(got) === set(c.expect)) passed++
    else failures.push({ said: c.said, expected: c.expect, got })
    onProgress?.(i + 1, cases.length)
  }
  const run: BenchRun = { at: nowIso(), engine, total: cases.length, passed, byAi, failures, ms: Date.now() - t0 }
  await setMeta('benchRuns', [run, ...(await getBenchRuns())].slice(0, 5))
  return run
}

/** Coût approximatif d'un passage, en dollars : environ 6 000 jetons lus et 400 écrits par phrase confiée à l'IA. */
export function benchCost(engine: AiEngine, aiCases: number): number {
  const per = engine === 'auto' ? 6000 * 0.1e-6 + 400 * 0.5e-6 + 0.3 * (6000 * 2e-6 + 400 * 10e-6) : 6000 * 2e-6 + 400 * 10e-6
  return per * aiCases
}
