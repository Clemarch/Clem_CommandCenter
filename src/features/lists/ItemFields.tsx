import { useLayoutEffect, useRef, useState } from 'react'
import type { ListItem } from '../../db/types'
import { updateListItem } from '../../domain/actions'

type Patch = Partial<Pick<ListItem, 'text' | 'summary' | 'notes' | 'url'>>

/** Un champ qui grandit avec son texte : un long collage reste lisible en entier. */
function Grow({ label, value, onChange, placeholder, rows = 1 }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; rows?: number }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight + 2, 420)}px`
  }, [value])
  return (
    <label className="block">
      <span className="mb-1 block px-1 text-[12.5px] text-ink-3">{label}</span>
      <textarea ref={ref} rows={rows} className="field block w-full resize-none !leading-snug" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </label>
  )
}

/** « instagram.com/reel/x » collé sans https:// reste un lien. */
export const asUrl = (raw: string): string | undefined => {
  const t = raw.trim()
  if (!t) return undefined
  return /^https?:\/\//i.test(t) ? t : /^[\w-]+(?:\.[\w-]+)+(?:[/?#]\S*)?$/.test(t) ? `https://${t}` : undefined
}

/**
 * V0.81 : tout le texte d'un élément se modifie : nom, description, résumé, lien. Enregistré à chaque frappe, car fermer la
 * feuille ne prévenait pas toujours le champ (le changement se perdait).
 */
export function ItemFields({ item, onChange }: { item: ListItem; onChange: (patch: Patch) => void }) {
  const [text, setText] = useState(item.text)
  const [summary, setSummary] = useState(item.summary ?? '')
  const [notes, setNotes] = useState(item.notes ?? '')
  const [url, setUrl] = useState(item.url ?? '')
  const save = (patch: Patch) => {
    onChange(patch)
    const { text: name, ...rest } = patch
    void updateListItem(item.id, name ?? item.text, rest)
  }
  return (
    <div className="space-y-2">
      <Grow label="Nom" value={text} onChange={(v) => { setText(v); if (v.trim()) save({ text: v.trim() }) }} />
      <Grow label="Description" rows={4} value={notes} placeholder="Écris ou colle ce que tu veux garder…" onChange={(v) => { setNotes(v); save({ notes: v || undefined }) }} />
      {(item.summary !== undefined || summary) && <Grow label="Résumé" value={summary} onChange={(v) => { setSummary(v); save({ summary: v }) }} />}
      <label className="block">
        <span className="mb-1 block px-1 text-[12.5px] text-ink-3">Lien</span>
        <input className="field" inputMode="url" autoCapitalize="none" autoCorrect="off" placeholder="https://…" value={url} onChange={(e) => { const v = e.target.value; setUrl(v); if (!v.trim() || asUrl(v)) save({ url: asUrl(v) }) }} />
      </label>
    </div>
  )
}
