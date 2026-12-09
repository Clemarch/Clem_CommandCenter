/** Réglages › Jarvis › Mots-règles (V0.24) : des mots qui règlent quelque chose au lieu d'aller dans le titre. */
import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { DEFAULT_WORD_RULES, EFFECT_LABEL, setWordRules, type WordEffect, type WordRule } from '../../domain/jarvis/wordRules'

const EFFECTS: WordEffect[] = ['intensity', 'importance', 'urgency', 'thread', 'duration', 'tag']
const LEVELS = [[3, 'max (3)'], [2, 'haute (2)'], [1, 'faible (1)'], [0, 'nulle (0)']] as const
const NUDGE = [[0, 'sans relance'], [1, 'relance chaque jour'], [2, 'tous les 2 jours'], [3, 'tous les 3 jours'], [7, 'chaque semaine'], [14, 'toutes les 2 semaines']] as const
const DURATION = [[10, '10 min'], [15, '15 min'], [30, '30 min'], [45, '45 min'], [60, '1 h'], [90, '1 h 30'], [120, '2 h'], [180, '3 h']] as const

function describe(r: WordRule): string {
  const v = Number(r.value)
  switch (r.effect) {
    case 'intensity': return `devant important / urgent : ${LEVELS.find(([n]) => n === v)?.[1] ?? v}`
    case 'importance': return `importance ${LEVELS.find(([n]) => n === v)?.[1] ?? v}`
    case 'urgency': return `urgence ${LEVELS.find(([n]) => n === v)?.[1] ?? v}`
    case 'thread': return `fil continu${v > 0 ? `, ${NUDGE.find(([n]) => n === v)?.[1] ?? `tous les ${v} j`}` : ''}`
    case 'duration': return `durée ${DURATION.find(([n]) => n === v)?.[1] ?? `${v} min`}`
    case 'tag': return `tag #${String(r.value ?? '').replace(/^#/, '')}`
  }
}

function ValuePicker({ rule, onChange }: { rule: WordRule; onChange: (v: number | string) => void }) {
  if (rule.effect === 'tag') return <input className="field w-full !py-2 text-[15px]" placeholder="tag (ex. travail)" value={String(rule.value ?? '')} onChange={(e) => onChange(e.target.value.replace(/^#/, ''))} aria-label="Tag" />
  const opts = rule.effect === 'thread' ? NUDGE : rule.effect === 'duration' ? DURATION : LEVELS
  return (
    <select className="field w-full !py-2 text-[15px]" value={Number(rule.value ?? opts[0][0])} onChange={(e) => onChange(Number(e.target.value))} aria-label="Valeur">
      {opts.map(([n, l]) => <option key={n} value={n}>{l}</option>)}
    </select>
  )
}

export function WordRulesCard() {
  const rules = useLiveQuery(async () => ((await db.meta.get('wordRules'))?.value as WordRule[] | undefined) ?? DEFAULT_WORD_RULES, [], DEFAULT_WORD_RULES)
  const custom = useLiveQuery(async () => Boolean(await db.meta.get('wordRules')), [], false)
  const [edit, setEdit] = useState<number | null>(null)
  const [draft, setDraft] = useState<WordRule>({ word: '', effect: 'importance', value: 3 })
  const save = (next: WordRule[]) => setWordRules(next)
  const put = (i: number, r: WordRule) => void save(rules.map((x, j) => (j === i ? r : x)))
  return (
    <div>
      <div className="text-[14px] font-semibold">Mots-règles</div>
      <p className="mt-0.5 text-[12.5px] text-ink-3">Ces mots ne vont jamais dans un titre : ils règlent l’importance, l’urgence, le type (fil continu), la durée ou un tag. Ex. « hyper important » → importance max ; « tâche continue » → fil continu. Jarvis et Claude les appliquent à chaque demande.</p>
      <ul className="mt-2 divide-y divide-line">
        {rules.map((r, i) => (
          <li key={`${r.word}-${i}`} className="py-1.5">
            {edit === i ? (
              <div className="space-y-2 py-1">
                <input className="field w-full !py-2 text-[15px]" value={r.word} onChange={(e) => put(i, { ...r, word: e.target.value })} aria-label="Mot" />
                <select className="field w-full !py-2 text-[15px]" value={r.effect} onChange={(e) => put(i, { ...r, effect: e.target.value as WordEffect, value: e.target.value === 'tag' ? '' : e.target.value === 'duration' ? 15 : e.target.value === 'thread' ? 0 : 3 })} aria-label="Effet">
                  {EFFECTS.map((k) => <option key={k} value={k}>{EFFECT_LABEL[k]}</option>)}
                </select>
                <ValuePicker rule={r} onChange={(v) => put(i, { ...r, value: v })} />
                <div className="flex gap-2">
                  <button className="h-11 flex-1 rounded-xl bg-accent text-[15px] font-semibold text-accent-ink" onClick={() => setEdit(null)}>OK</button>
                  <button className="h-11 flex-1 rounded-xl bg-bg-3 text-[15px] font-semibold text-[#ff3b30]" onClick={() => { void save(rules.filter((_, j) => j !== i)); setEdit(null) }}>Supprimer</button>
                </div>
              </div>
            ) : (
              <button className="flex w-full items-baseline justify-between gap-3 py-1 text-left" onClick={() => setEdit(i)}>
                <span className="text-[15px] font-semibold">« {r.word} »</span>
                <span className="text-right text-[13px] text-ink-3">{describe(r)}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-2 space-y-2 rounded-xl bg-bg-3 p-3">
        <div className="text-[13px] font-semibold text-ink-2">Ajouter un mot</div>
        <input className="field w-full !py-2 text-[15px]" placeholder="Mot ou expression (ex. « pour hier »)" value={draft.word} onChange={(e) => setDraft({ ...draft, word: e.target.value })} aria-label="Nouveau mot" />
        <select className="field w-full !py-2 text-[15px]" value={draft.effect} onChange={(e) => setDraft({ ...draft, effect: e.target.value as WordEffect, value: e.target.value === 'tag' ? '' : e.target.value === 'duration' ? 15 : e.target.value === 'thread' ? 0 : 3 })} aria-label="Effet du nouveau mot">
          {EFFECTS.map((k) => <option key={k} value={k}>{EFFECT_LABEL[k]}</option>)}
        </select>
        <ValuePicker rule={draft} onChange={(v) => setDraft({ ...draft, value: v })} />
        <button className="h-11 w-full rounded-xl bg-accent text-[15px] font-semibold text-accent-ink disabled:opacity-40" disabled={!draft.word.trim() || (draft.effect === 'tag' && !String(draft.value ?? '').trim())} onClick={() => { void save([...rules, { ...draft, word: draft.word.trim() }]); setDraft({ word: '', effect: draft.effect, value: draft.value }) }}>Ajouter</button>
      </div>
      {custom && <button className="mt-2 h-11 w-full rounded-xl text-[14px] font-semibold text-ink-3" onClick={() => void setWordRules(null)}>Remettre les mots par défaut</button>}
    </div>
  )
}
