import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Header, Button, SectionTitle, Empty } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { addTagAlias, getTagAliases, listTags, mergeTag, removeTagAlias } from '../../domain/actions'
import { normalizeTag, tagKey } from '../../domain/rules/tags'

/** Réglages › Tags : voir tous les tags, fusionner les doublons, gérer les synonymes (#health → #santé). */
export function TagsView() {
  const { pop, push } = useNav()
  const toast = useToast()
  const data = useLiveQuery(async () => {
    await Promise.all([db.tasks.count(), db.notes.count(), db.meta.get('tagAliases')])
    return { tags: await listTags(), aliases: await getTagAliases() }
  }, [], { tags: [], aliases: {} })
  const [sel, setSel] = useState<string | null>(null)
  const [into, setInto] = useState('')
  const [alias, setAlias] = useState('')
  const [target, setTarget] = useState('')

  // Doublons hérités (avant la v0.2.1) : même tag à l'accent ou la casse près
  const groups = new Map<string, string[]>()
  for (const { tag } of data.tags) groups.set(tagKey(tag), [...(groups.get(tagKey(tag)) ?? []), tag])
  const dupes = [...groups.values()].filter((g) => g.length > 1)
  const count = (t: string) => data.tags.find((x) => x.tag === t)?.count ?? 0
  const merge = async (from: string, to: string) => toast.show(`#${from} → #${to}`, { undo: await mergeTag(from, to) })

  return (
    <>
      <Header title="Tags" kicker="Réglages" onBack={pop} />
      <div className="px-4">
        <p className="px-1 pb-2 text-[13.5px] leading-snug text-ink-3">Un sujet = un tag. Les accents et majuscules ne comptent pas : taper #Sante ou #SANTÉ ajoute #santé s’il existe déjà. Pour un vrai synonyme (#health), fusionne-le ici : il deviendra un alias et sera remplacé tout seul à l’avenir.</p>

        {dupes.length > 0 && (
          <>
            <SectionTitle count={dupes.length}>Doublons à fusionner</SectionTitle>
            <div className="card divide-y divide-line">
              {dupes.map((g) => {
                const [keep, ...rest] = [...g].sort((a, b) => count(b) - count(a))
                return (
                  <div key={keep} className="flex items-center gap-3 px-4 py-3">
                    <span className="min-w-0 flex-1 text-[15px]">{g.map((t) => `#${t}`).join(' · ')}</span>
                    <Button variant="tinted" onClick={async () => { for (const r of rest) await merge(r, keep) }}>Garder #{keep}</Button>
                  </div>
                )
              })}
            </div>
          </>
        )}

        <SectionTitle count={data.tags.length}>Tous les tags</SectionTitle>
        {data.tags.length === 0 ? <Empty>Aucun tag pour l’instant. Ajoute-en dans une tâche ou une note, ou tape #mot dans une note.</Empty> : (
          <div className="card divide-y divide-line">
            {data.tags.map(({ tag, count: n }) => (
              <button key={tag} className="flex w-full items-center gap-3 px-4 py-3 text-left active:bg-bg-3" onClick={() => { setSel(tag); setInto('') }}>
                <span className="flex-1 text-[16px]">#{tag}</span>
                <span className="num text-[14px] text-ink-3">{n}</span>
              </button>
            ))}
          </div>
        )}

        <SectionTitle count={Object.keys(data.aliases).length}>Synonymes</SectionTitle>
        <div className="card space-y-3 p-4">
          {Object.entries(data.aliases).map(([a, t]) => (
            <div key={a} className="flex items-center gap-2 text-[15px]">
              <span className="flex-1">#{a} <span className="text-ink-3">→</span> #{t}</span>
              <button className="tap -my-2 text-[12.5px] text-ink-3" onClick={() => removeTagAlias(a)}>Retirer</button>
            </div>
          ))}
          <form className="flex items-center gap-2" onSubmit={async (e) => { e.preventDefault(); if (!alias.trim() || !target) return; await addTagAlias(alias, target); setAlias(''); toast.show(`#${normalizeTag(alias)} → #${target}`) }}>
            <input className="field" placeholder="health" value={alias} onChange={(e) => setAlias(e.target.value)} autoCapitalize="none" />
            <span className="text-ink-3">→</span>
            <select className="field" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">tag…</option>
              {data.tags.map((t) => <option key={t.tag} value={t.tag}>#{t.tag}</option>)}
            </select>
            <Button variant="primary" type="submit" disabled={!alias.trim() || !target}>OK</Button>
          </form>
        </div>
      </div>

      <Sheet open={!!sel} onClose={() => setSel(null)} title={sel ? `#${sel}` : ''}>
        {sel && (
          <div className="space-y-3 pb-2">
            <Button className="w-full" onClick={() => { setSel(null); push({ kind: 'search', q: `#${sel}` }) }}>Voir les {count(sel)} éléments</Button>
            <form className="space-y-2" onSubmit={async (e) => { e.preventDefault(); const to = normalizeTag(into); if (!to) return; await merge(sel, data.tags.find((t) => tagKey(t.tag) === tagKey(to))?.tag ?? to); setSel(null) }}>
              <div className="text-[14px] text-ink-2">Renommer ou fusionner dans :</div>
              <div className="flex gap-2">
                <input className="field" list="tag-targets" placeholder="nouveau nom ou tag existant" value={into} onChange={(e) => setInto(e.target.value)} autoCapitalize="none" />
                <Button variant="primary" type="submit" disabled={!normalizeTag(into)}>OK</Button>
              </div>
              <datalist id="tag-targets">{data.tags.filter((t) => t.tag !== sel).map((t) => <option key={t.tag} value={t.tag} />)}</datalist>
              <p className="text-[12.5px] text-ink-3">Toutes les tâches et notes passent sur le nouveau tag ; #{sel} devient un synonyme.</p>
            </form>
          </div>
        )}
      </Sheet>
    </>
  )
}
