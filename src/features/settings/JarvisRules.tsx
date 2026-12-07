import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { deleteRule } from '../../domain/jarvis/run'
import type { LangRule } from '../../domain/jarvis/parse'

/** Ce que Jarvis a appris de ton langage : chaque règle se lit et s'efface. */
export function JarvisRules() {
  const data = useLiveQuery(async () => {
    const [rules, lists, projects, resolutions] = await Promise.all([
      db.meta.get('jarvisRules').then((r) => (r?.value as LangRule[] | undefined) ?? []),
      db.lists.toArray(), db.projects.toArray(), db.resolutions.toArray(),
    ])
    const name = (arr: Array<{ id: string; name: string }>, id?: string) => arr.find((x) => x.id === id)?.name ?? '?'
    return rules.map((r) => ({
      r,
      label: r.listId ? `la liste ${name(lists, r.listId)}`
        : r.projectId && !r.thread ? `le projet ${name(projects, r.projectId)}`
        : r.resolutionId ? `le suivi ${name(resolutions, r.resolutionId)}`
        : `un fil continu${r.nudgeEveryDays ? `, relance tous les ${r.nudgeEveryDays} jours` : ''}`,
    }))
  }, [], [])
  return (
    <div className="space-y-2">
      <p className="text-[14px] font-semibold">Ce que Jarvis a appris</p>
      {data.length === 0
        ? <p className="text-[12.5px] text-ink-3">Rien pour l’instant. Corrige-le (« non, je voulais un fil continu tous les 2 jours ») ou dicte une règle (« retiens que quand je dis bouffe, c’est la liste Courses ») : il s’en souviendra.</p>
        : <ul className="divide-y divide-line">
            {data.map(({ r, label }) => (
              <li key={r.word + r.at} className="flex items-center gap-3 py-2">
                <span className="flex-1 text-[14px]">« {r.word} » → {label}</span>
                <button className="tap shrink-0 text-[13px] text-ink-3" onClick={() => void deleteRule(r.word, r.at)}>Oublier</button>
              </li>
            ))}
          </ul>}
    </div>
  )
}
