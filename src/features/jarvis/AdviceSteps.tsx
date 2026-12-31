import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { useNav } from '../../app/nav'
import type { Advice, Kept } from '../../domain/jarvis/advice'
import type { JarvisResult } from '../../domain/jarvis/run'
import { fmtDuration } from '../../domain/rules/plan'
import { domainOf } from '../../lib/text'

const site = (url: string) => { const d = domainOf(url); return /instagram/.test(d) ? 'Instagram' : /youtu/.test(d) ? 'YouTube' : /tiktok/.test(d) ? 'TikTok' : d }

/** V1.02 : un conseil : une étape par ligne, sa raison, et ce que tu avais gardé, à un toucher. */
export function AdviceSteps({ id, advice: a, onGo, onDone }: { id: string; advice: Advice; onGo: () => void; onDone: (r: JarvisResult) => void }) {
  const { push } = useNav()
  const [busy, setBusy] = useState(false)
  const plan = useLiveQuery(async () => { const t = a.planId ? await (a.project ? db.projects : db.tasks).get(a.planId) : undefined; return t && !t.deletedAt ? t.id : undefined }, [a.planId, a.project])
  const ordered = a.kind === 'parcours' || a.kind === 'plan'
  const open = (k: Kept) => {
    onGo()
    push(k.type === 'doc' ? { kind: 'doc', id: k.id } : k.type === 'listItem' ? { kind: 'list', id: k.listId!, item: k.id } : { kind: k.type, id: k.id })
  }
  const make = async () => {
    setBusy(true)
    try { onDone(await (await import('../../domain/jarvis/advice')).planFromAdvice(id)) } finally { setBusy(false) }
  }
  const link = 'inline-flex min-h-[36px] max-w-full items-center gap-1 text-left text-[13.5px] font-semibold text-accent wrap-anywhere'
  return (
    <div className="rounded-2xl bg-bg-2 px-3.5 py-2">
      <ol className="divide-y divide-line" aria-label={a.title}>
        {a.steps.map((s, i) => (
          <li key={i} className="flex gap-3 py-2.5">
            <span className="num mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent/15 text-[13px] font-bold text-accent" aria-hidden>{ordered ? i + 1 : a.kind === 'choix' && i === 0 ? '★' : '·'}</span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 text-[15px] font-semibold leading-snug wrap-anywhere">{s.title}</span>
                {s.min && <span className="num shrink-0 text-[12.5px] text-ink-3">{fmtDuration(s.min)}</span>}
              </div>
              {s.why && <p className="mt-0.5 text-[14px] leading-snug text-ink-2 wrap-anywhere">{s.why}</p>}
              {/* Un seul lien par étape : la vidéo ou la page gardée, sinon l'élément dans sa liste */}
              {s.kept
                ? <div className="flex flex-wrap items-center gap-x-3">
                    {s.kept.url
                      ? <a href={s.kept.url} target="_blank" rel="noopener noreferrer" className={link} aria-label={`Ouvrir ${s.kept.label} sur ${site(s.kept.url)}`}>{s.kept.label} <span aria-hidden>↗</span></a>
                      : <button className={link} onClick={() => open(s.kept!)}>{s.kept.label} ›</button>}
                    {s.kept.done && <span className="text-[12.5px] text-ink-3">déjà coché</span>}
                  </div>
                : <p className="mt-1 text-[12.5px] text-ink-3">Mon idée, pas dans tes listes</p>}
            </div>
          </li>
        ))}
      </ol>
      {a.now && <p className="border-t border-line py-2.5 text-[14.5px] leading-snug wrap-anywhere"><span className="font-semibold">Pour commencer : </span>{a.now}</p>}
      {a.aside && <p className="pb-2 text-[13px] leading-snug text-ink-3 wrap-anywhere">{a.aside}</p>}
      {ordered && a.steps.length >= 2 && (plan
        ? <button className="mb-1.5 w-full rounded-xl bg-bg-3 px-3 py-2.5 text-[14.5px] font-semibold text-accent" onClick={() => { onGo(); push({ kind: a.project ? 'project' : 'task', id: plan }) }}>✓ {a.project ? 'Dans tes projets' : 'Plan créé'}, l’ouvrir ›</button>
        : <button disabled={busy} className="mb-1.5 w-full rounded-xl bg-accent/15 px-3 py-2.5 text-[14.5px] font-semibold text-accent disabled:opacity-50" onClick={() => void make()}>{a.project ? 'En faire un projet' : 'En faire un plan à cocher'}</button>)}
    </div>
  )
}
