import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { deleteRule, forgetLesson } from '../../domain/jarvis/run'
import type { LangRule, Lesson } from '../../domain/jarvis/parse'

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
      <Lessons />
    </div>
  )
}

/** Corrections retenues (V0.18) : envoyées à l'IA comme exemples pour ne pas refaire la même erreur. */
function Lessons() {
  const lessons = useLiveQuery(async () => ((await db.meta.get('jarvisLessons'))?.value as Lesson[] | undefined) ?? [], [], [])
  if (!lessons.length) return <p className="pt-1 text-[12.5px] text-ink-3">Quand tu touches Annuler puis redemandes autrement, ou que tu corriges (« non, je voulais… »), Jarvis retient la leçon et ne refait pas l’erreur.</p>
  return (
    <>
      <p className="pt-2 text-[14px] font-semibold">Corrections retenues</p>
      <ul className="divide-y divide-line">
        {lessons.map((l) => (
          <li key={l.at} className="flex items-start gap-3 py-2">
            <span className="flex-1 text-[13.5px]">« {l.said} »<span className="block text-ink-3">pas : {l.wrong}<br />mais : {l.right}</span></span>
            <button className="tap shrink-0 text-[13px] text-ink-3" onClick={() => void forgetLesson(l.at)}>Oublier</button>
          </li>
        ))}
      </ul>
    </>
  )
}
