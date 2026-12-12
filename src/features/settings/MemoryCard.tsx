/** Réglages › Jarvis › Ce que Jarvis sait de toi (V0.23) : la mémoire envoyée à l'IA, lisible et modifiable. */
import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { addFact, removeFact, updateFact, type Fact } from '../../domain/jarvis/memory'
import { forgetArchive, type PastExchange } from '../../domain/jarvis/recall'

export function MemoryCard() {
  const facts = useLiveQuery(async () => ((await db.meta.get('jarvisMemory'))?.value as Fact[] | undefined) ?? [], [], [] as Fact[])
  const past = useLiveQuery(async () => ((await db.meta.get('jarvisArchive'))?.value as PastExchange[] | undefined)?.length ?? 0, [], 0)
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [text, setText] = useState('')
  const add = async () => { if (draft.trim().length >= 3) { await addFact(draft); setDraft('') } }
  return (
    <div>
      <div className="text-[14px] font-semibold">Ce que Jarvis sait de toi</div>
      <p className="mt-0.5 text-[12.5px] text-ink-3">Envoyé à l’IA avec chaque demande : tes préférences, ton vocabulaire, tes habitudes. Dis aussi « Jarvis, retiens que… ».</p>
      <ul className="mt-2 divide-y divide-line">
        {facts.map((f) => (
          <li key={f.at} className="flex items-start gap-2 py-2">
            {editing === f.at ? (
              <>
                <input className="field flex-1 !py-1.5 text-[14px]" value={text} autoFocus onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { void updateFact(f.at, text); setEditing(null) } }} />
                <button className="text-[13.5px] font-semibold text-accent" onClick={() => { void updateFact(f.at, text); setEditing(null) }}>OK</button>
              </>
            ) : (
              <>
                <button className="flex-1 text-left text-[14px]" onClick={() => { setEditing(f.at); setText(f.text) }}>{f.text}</button>
                <button aria-label={`Oublier : ${f.text}`} className="px-1 text-[15px] text-ink-3" onClick={() => void removeFact(f.at)}>×</button>
              </>
            )}
          </li>
        ))}
        {!facts.length && <li className="py-2 text-[13.5px] text-ink-3">Rien pour l’instant.</li>}
      </ul>
      <div className="mt-1 flex gap-2">
        <input className="field flex-1 !py-1.5 text-[14px]" placeholder="Ex. : mes projets de voyage commencent par un emoji drapeau" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void add() }} />
        <button className="text-[14px] font-semibold text-accent disabled:opacity-40" disabled={draft.trim().length < 3} onClick={() => void add()}>Ajouter</button>
      </div>
      <p className="mt-3 text-[12.5px] text-ink-3">
        Mémoire longue : {past ? `${past} ancien${past > 1 ? 's' : ''} échange${past > 1 ? 's' : ''} gardé${past > 1 ? 's' : ''} sur l’iPhone` : 'vide'}. Jarvis y retrouve les échanges liés à ta demande (recherche locale, gratuite) pour rester cohérent.
        {past > 0 && <button className="ml-1 font-semibold text-accent" onClick={() => void forgetArchive()}>Tout oublier</button>}
      </p>
    </div>
  )
}
