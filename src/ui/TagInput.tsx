import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/schema'
import { getTagAliases, listTags } from '../domain/actions'
import { canonicalTag, normalizeTag, suggestTags } from '../domain/rules/tags'

/**
 * Saisie de tags : puces + champ. Pendant la frappe, les tags existants sont proposés
 * (« sa » → #santé, « heal » → #santé si c'est un alias). Un tag tapé « Sante » rejoint « santé ».
 */
export function TagInput({ tags, onChange, onTag, placeholder = 'Ajouter un tag…' }: {
  tags: string[]
  onChange: (tags: string[]) => void
  onTag?: (t: string) => void
  placeholder?: string
}) {
  const [text, setText] = useState('')
  const [focused, setFocused] = useState(false)
  // useLiveQuery se rafraîchit quand tâches, notes ou alias changent
  const data = useLiveQuery(async () => {
    await Promise.all([db.tasks.count(), db.notes.count(), db.meta.get('tagAliases')])
    return { known: await listTags(), aliases: await getTagAliases() }
  }, [], { known: [], aliases: {} })

  const add = (raw: string) => {
    const t = canonicalTag(raw, data.known.map((k) => k.tag), data.aliases)
    setText('')
    if (t && !tags.includes(t)) onChange([...tags, t].sort())
  }
  const commitTyped = () => { const parts = text.split(/[,\s]+/).filter((p) => normalizeTag(p)); parts.forEach(add) }
  const suggestions = focused || text ? suggestTags(text, data.known, data.aliases, tags, text ? 6 : 5) : []
  const typed = canonicalTag(text, data.known.map((k) => k.tag), data.aliases)
  const isNew = Boolean(text && normalizeTag(text) && !suggestions.includes(typed) && !tags.includes(typed))

  return (
    <div className="min-w-0 flex-1">
      <div className="field flex min-h-11 flex-wrap items-center gap-1.5 !py-1.5">
        {tags.map((t) => (
          <span key={t} className="flex items-center rounded-full bg-accent/12 pl-2.5 text-[13.5px] text-accent">
            <button type="button" onClick={() => onTag?.(t)}>#{t}</button>
            <button type="button" aria-label={`Retirer #${t}`} className="px-2 py-0.5 text-[15px] leading-none opacity-70" onClick={() => onChange(tags.filter((x) => x !== t))}>×</button>
          </span>
        ))}
        <input
          className="min-w-24 flex-1 bg-transparent text-[15px] outline-none"
          placeholder={tags.length ? '' : placeholder}
          value={text}
          autoCapitalize="none"
          autoCorrect="off"
          enterKeyHint="done"
          onFocus={() => setFocused(true)}
          onBlur={() => { window.setTimeout(() => setFocused(false), 150); if (text.trim()) commitTyped() }}
          onChange={(e) => {
            const v = e.target.value
            if (/[,\s]$/.test(v) && v.trim()) { v.split(/[,\s]+/).filter(Boolean).forEach(add) } else setText(v)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); if (text.trim()) commitTyped() }
            if (e.key === 'Backspace' && !text && tags.length) onChange(tags.slice(0, -1))
          }}
        />
      </div>
      {(suggestions.length > 0 || isNew) && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {suggestions.map((s) => (
            <button key={s} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => add(s)} className="rounded-full border border-line bg-bg-2 px-2.5 py-1 text-[13px] text-ink-2">#{s}</button>
          ))}
          {isNew && <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => add(text)} className="rounded-full border border-dashed border-line px-2.5 py-1 text-[13px] text-ink-3">Créer #{typed}</button>}
        </div>
      )}
    </div>
  )
}
