import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { searchByMeaning, type MeaningHit } from '../../domain/jarvis/run'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Header, SectionTitle, Empty } from '../../ui/primitives'
import { IconSearch } from '../../ui/icons'
import { useNav, type Screen } from '../../app/nav'
import { isEmptyGroups, searchAll, type SearchData, type SearchHit } from '../../domain/search'

export function SearchView({ initial }: { initial?: string }) {
  const { pop, push } = useNav()
  const [q, setQ] = useState(initial ?? '')
  const data = useLiveQuery(async (): Promise<SearchData> => {
    const [tasks, items, lists, notes, projects, inbox, attachments] = await Promise.all([
      db.tasks.toArray(), db.listItems.toArray(), db.lists.toArray(), db.notes.toArray(), db.projects.toArray(), db.inbox.toArray(),
      db.attachments.filter((a) => Boolean(a.name || a.text)).toArray(),
    ])
    const aliases = ((await db.meta.get('tagAliases'))?.value ?? {}) as Record<string, string>
    const docs = attachments.map(({ id, name, text, mime }) => ({ id, name, text, mime }))
    const cards = ((await db.meta.get('docs'))?.value ?? {}) as Record<string, { image?: boolean }>
    const imageDocs = new Set(Object.keys(cards).filter((id) => cards[id].image))
    return { aliases, tasks, items, lists, notes, projects, inbox, docs, imageDocs }
  }, [])
  // V0.41 : la saisie d'abord, la recherche juste après (pas de lettre qui traîne sur une grosse base)
  const dq = useDeferredValue(q)
  const groups = useMemo(() => (data ? searchAll(data, dq) : null), [data, dq])

  // V0.22 : par le sens (mots proches et liens), puis, à la demande, avec l'IA (synonymes, tri par pertinence)
  const [meaning, setMeaning] = useState<{ q: string; hits: MeaningHit[]; ai: boolean } | null>(null)
  const [asking, setAsking] = useState(false)
  useEffect(() => {
    const query = q.trim()
    if (query.length < 3 || query.startsWith('#')) { setMeaning(null); return }
    const t = setTimeout(() => void searchByMeaning(query).then((r) => setMeaning({ q: query, ...r })).catch(() => {}), 350)
    return () => clearTimeout(t)
  }, [q])
  const askAi = async () => {
    setAsking(true)
    try { const r = await searchByMeaning(q, { ai: true }); setMeaning({ q: q.trim(), ...r }) } finally { setAsking(false) }
  }
  const shown = new Set(groups ? [...groups.projects, ...groups.tasks, ...groups.notes, ...groups.lists].map((h) => h.key) : [])
  const meaningHits = (meaning?.q === q.trim() ? meaning.hits : []).filter((h) => meaning?.ai || !shown.has(h.id))
  const screenOf = (h: MeaningHit): Screen => (h.type === 'doc' ? { kind: 'doc', id: h.id, ...(h.page ? { page: h.page } : {}) } : h.type === 'task' ? { kind: 'task', id: h.id } : h.type === 'note' ? { kind: 'note', id: h.id } : h.type === 'project' ? { kind: 'project', id: h.id } : h.type === 'list' ? { kind: 'list', id: h.id } : { kind: 'tasks' })
  const ICON: Record<string, string> = { doc: '📄', task: '☐', note: '✎', project: '◆', resolution: '◎', list: '≡' }

  const block = (title: string, hits: SearchHit[]) => hits.length > 0 && (
    <section key={title}>
      <SectionTitle count={hits.length}>{title}</SectionTitle>
      <div className="card divide-y divide-line">
        {hits.map((h) => (
          <button key={h.key} onClick={() => push(h.screen)} className="block w-full px-4 py-3 text-left active:opacity-70">
            <div className="wrap-anywhere text-[15.5px]">{h.label}</div>
            {h.sub && <div className="text-[12px] text-ink-3">{h.sub}</div>}
            {h.snippet && <div className="mt-0.5 block wrap-anywhere text-[12.5px] text-ink-2">{h.snippet}</div>}
          </button>
        ))}
      </div>
    </section>
  )

  return (
    <>
      <Header title="Rechercher" onBack={pop} />
      <div className="px-4">
        <label className="relative block">
          <IconSearch className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" width={18} height={18} />
          <input autoFocus type="search" className="field !pl-9" placeholder="Tout : tâches, listes, notes, PDF, Inbox, #tag…" value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" />
        </label>
        {groups && isEmptyGroups(groups) && <Empty>Rien trouvé avec ces mots exacts.</Empty>}
        {groups && [block('Projets', groups.projects), block('Tâches', groups.tasks), block('Listes', groups.lists), block('Notes', groups.notes), block('Documents', groups.docs), block('À ranger (Inbox)', groups.inbox)]}
        {q.trim().length >= 3 && !q.trim().startsWith('#') && (
          <section>
            <SectionTitle count={meaningHits.length || undefined} right={<button className="tap text-[13.5px] text-accent" disabled={asking} onClick={() => void askAi()}>{asking ? 'Jarvis cherche…' : meaning?.ai ? 'Relancer avec Jarvis' : 'Chercher avec Jarvis'}</button>}>Par le sens</SectionTitle>
            {meaningHits.length > 0 ? (
              <div className="card divide-y divide-line">
                {meaningHits.map((h) => (
                  <button key={`${h.type}:${h.id}:${h.why}`} onClick={() => push(screenOf(h))} className="flex w-full items-center gap-2.5 px-4 py-3 text-left active:opacity-70">
                    <span className="w-4 shrink-0 text-center text-ink-3" aria-hidden>{ICON[h.type] ?? '•'}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block wrap-anywhere text-[15.5px]">{h.label}</span>
                      <span className="block wrap-anywhere text-[12px] text-ink-3">{h.why}</span>
                    </span>
                  </button>
                ))}
              </div>
            ) : <Empty>{meaning?.ai ? 'Jarvis n’a rien trouvé qui réponde.' : 'Rien de proche par les mots : « Chercher avec Jarvis » cherche aussi les synonymes.'}</Empty>}
          </section>
        )}
        {!groups && <p className="px-1 pt-3 text-[13px] text-ink-3">Astuce : tape « #santé » pour voir tout ce qui porte ce tag.</p>}
      </div>
    </>
  )
}
