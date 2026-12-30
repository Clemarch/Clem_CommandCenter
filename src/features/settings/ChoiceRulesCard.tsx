/** Réglages › Jarvis › Règles de rangement (V0.77) : ce que Jarvis a tiré de tes choix, lisible et modifiable. */
import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { removeChoiceRule, RULES, saveChoiceRule, type ChoiceRule } from '../../domain/jarvis/choices'

export function ChoiceRulesCard() {
  const rules = useLiveQuery(async () => ((await db.meta.get(RULES))?.value as ChoiceRule[] | undefined) ?? [], [], [] as ChoiceRule[])
  const [draft, setDraft] = useState('')
  const add = async () => { if (draft.trim()) { await saveChoiceRule(draft); setDraft('') } }
  return (
    <div>
      <p className="text-[12.5px] text-ink-3">Suivies pour chaque lien, image ou note que tu envoies. Après trois rangements identiques, Jarvis t’en propose une.</p>
      <ul className="mt-2 divide-y divide-line">
        {rules.map((r) => (
          <li key={r.id} className="flex items-center gap-2 py-2">
            <input className="field min-w-0 flex-1 !py-1.5 text-[14px]" aria-label="Règle" defaultValue={r.text} onBlur={(e) => { if (e.target.value !== r.text) void saveChoiceRule(e.target.value, r.id) }} />
            <button aria-label={`Effacer la règle : ${r.text}`} className="tap shrink-0 px-1 text-[15px] text-ink-3" onClick={() => void removeChoiceRule(r.id)}>×</button>
          </li>
        ))}
        {!rules.length && <li className="py-2 text-[13.5px] text-ink-3">Aucune règle pour l’instant.</li>}
      </ul>
      <div className="mt-1 flex gap-2">
        <input className="field min-w-0 flex-1 !py-1.5 text-[14px]" aria-label="Nouvelle règle" placeholder="Ex. : une recette va dans la liste « Cuisine »" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void add() }} />
        <button className="text-[14px] font-semibold text-accent disabled:opacity-40" disabled={!draft.trim()} onClick={() => void add()}>Ajouter</button>
      </div>
    </div>
  )
}
