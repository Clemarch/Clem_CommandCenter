/** Le haut de la page projet (V0.53) : cinq présentations, une par façon d'avancer. */
import { useState } from 'react'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { ProjectLook } from '../../db/types'
import { currentStep, dayInfo, dayRows, daysLeft, doable, dueLine, keptThings, lastSession, missing, nextUseful, openThreads, progress, READY_MAX, spanOf, stepsOf, type DayRow } from '../../domain/projectPage'
import { AttachmentView } from '../../ui/Attachment'
import { IconLink, IconList, IconNote } from '../../ui/icons'
import { Bar, Btn, Card, HeroTitle, Row, TaskRow, type PartProps } from './parts'
import { StepStrip } from './Blocks'

const hm = (d: Date) => format(d, "H' h 'mm").replace(/ 00$/, '')
const mins = (n: number) => (n < 60 ? `${n} min` : `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60}` : ''}`)

export function Hero({ look, ...p }: PartProps & { look: ProjectLook }) {
  switch (look) {
    case 'day': return <Day {...p} />
    case 'ready': return <Ready {...p} />
    case 'build': return <Build {...p} />
    case 'thread': return <Thread {...p} />
    case 'idea': return <Idea {...p} />
  }
}

const Hour = ({ d, pad }: { d: Date; pad?: boolean }) => <span className={`num pj-sub w-[62px] shrink-0 text-[14px] font-semibold whitespace-nowrap ${pad ? 'pt-2.5' : ''}`}>{hm(d)}</span>

function Day({ d, now, act }: PartProps) {
  const [all, setAll] = useState(false)
  const rows = dayRows(d, now)
  const info = dayInfo(d, now)
  // Une longue journée : le passé se replie, le reste tient dans l'écran
  const past = rows.filter((r) => r.kind === 'item' && r.past)
  const rest = rows.filter((r) => !(r.kind === 'item' && r.past))
  const shown = all ? rows : [...past.slice(-1), ...rest.slice(0, 6)]
  const openRow = (r: Extract<DayRow, { kind: 'item' }>) => { if (r.taskId) act.push({ kind: 'task', id: r.taskId }) }
  return (
    <Card className="space-y-3.5 py-4">
      <HeroTitle right={format(now, 'EEEE d', { locale: fr })}>Aujourd’hui</HeroTitle>
      {info.title && <p className="-mt-2 text-[14px] leading-snug">{info.title}</p>}
      {shown.length === 0 && <p className="pj-sub text-[14px]">Plus rien de prévu aujourd’hui.</p>}
      {shown.map((r) => r.kind === 'now' ? (
        <div key="now" className="flex items-center gap-2" aria-label={`Il est ${hm(now)}`}><span className="num w-[62px] shrink-0 text-[14px] font-bold whitespace-nowrap" style={{ color: 'var(--c-lv3)' }}>{hm(now)}</span><span className="h-0.5 flex-1" style={{ background: 'var(--c-lv3)' }} /></div>
      ) : r.kind === 'free' ? (
        <div key={`f${r.start.getTime()}`} className="flex gap-3">
          <Hour d={r.start} pad />
          <div className="min-w-0 flex-1 rounded-xl px-3 py-2.5" style={{ background: 'var(--pj-soft)' }}>
            <p className="text-[15px] leading-snug font-semibold" style={{ color: 'var(--pj)' }}>Libre jusqu’à {hm(r.end)}</p>
            {r.task && <button type="button" className="mt-0.5 block text-left text-[13px] leading-snug" onClick={() => act.open(r.task!)}>Le bon moment pour : {r.task.title} ({mins(r.task.durationMin ?? 30)})</button>}
            {r.task && <button type="button" className="tap -mb-2 text-[14px] font-semibold" style={{ color: 'var(--pj)' }} onClick={() => act.place(r.task!, r.start)}>Caler à {hm(r.start)}</button>}
          </div>
        </div>
      ) : (
        <button key={r.id} type="button" disabled={!r.taskId} onClick={() => openRow(r)} className={`flex w-full gap-3 text-left ${r.past ? 'opacity-75' : ''}`}>
          <Hour d={r.start} />
          <span className="min-w-0 flex-1"><span className="block wrap-anywhere text-[15px] leading-snug font-semibold">{r.title}</span>{(r.current || r.sub) && <span className="pj-sub block text-[13px]">{[r.current && `en ce moment, jusqu’à ${hm(r.end)}`, r.sub].filter(Boolean).join(' · ')}</span>}</span>
        </button>
      ))}
      {!all && rows.length > shown.length && <button type="button" className="tap -my-2 text-[14px] font-semibold" style={{ color: 'var(--pj)' }} onClick={() => setAll(true)}>Toute la journée</button>}
      {(info.sleep || info.tomorrow) && (
        <div className="pj-sub space-y-0.5 border-t border-line pt-3 text-[14px]">
          {info.sleep && <p>Nuit : {info.sleep}</p>}
          {info.tomorrow && <p>Demain : {info.tomorrow}</p>}
        </div>
      )}
    </Card>
  )
}

function Ready({ d, now, act }: PartProps) {
  const list = missing(d)
  const { done, total } = progress(d)
  const starts = (() => { const { start } = spanOf(d); return start && start > now })()
  return (
    <Card className="pt-4 pb-1">
      <HeroTitle right={total > 0 ? `${done} sur ${total}` : undefined}>{list.length ? `Il manque ${list.length} chose${list.length > 1 ? 's' : ''}${starts ? ' avant le départ' : ''}` : 'Tout est prêt'}</HeroTitle>
      {total > 0 && <div className="mt-3 mb-1.5"><Bar value={done / total} label={`${done} sur ${total} faites`} /></div>}
      {list.length === 0 && <p className="pj-sub py-3 text-[14px]">Rien ne bloque. Ajoute en bas ce qui te revient.</p>}
      {list.slice(0, READY_MAX).map((t) => {
        const n = daysLeft(t, now)
        const close = n !== undefined && n >= 0 && n <= 3 && !!t.hardDeadline
        return <TaskRow key={t.id} t={t} act={act} sub={dueLine(t, now)} strong={close} right={n !== undefined && n >= 0 ? <span className="num shrink-0 text-[14px] font-semibold" style={close ? { color: 'var(--c-lv3)' } : undefined}>{n === 0 ? 'Jour J' : `J-${n}`}</span> : undefined} />
      })}
    </Card>
  )
}

function Build({ d, now, act }: PartProps) {
  const [skip, setSkip] = useState(0)
  const steps = stepsOf(d, now)
  const step = currentStep(d, now)
  const t = nextUseful(d, now, skip)
  const { done, total } = progress(d)
  return (
    <Card className="space-y-3.5 py-4">
      <HeroTitle right={!step && total ? `${done} sur ${total}` : undefined}>{step ? `Étape ${steps.findIndex((s) => s.id === step.id) + 1} sur ${steps.length} : ${step.name}` : t ? 'La prochaine chose utile' : 'Rien à faire pour l’instant'}</HeroTitle>
      {steps.length > 1 ? <StepStrip steps={steps} /> : total > 0 && <Bar value={done / total} label={`${done} sur ${total} faites`} />}
      {t ? (
        <>
          <button type="button" onClick={() => act.open(t)} className="block w-full rounded-[14px] p-3 text-left" style={{ background: 'var(--pj-soft)' }}>
            <span className="block text-[15px] leading-snug font-semibold">{t.title}</span>
            <span className="pj-sub block text-[13px]">{[dueLine(t, now), t.durationMin ? mins(t.durationMin) : undefined].filter(Boolean).join(' · ') || 'La prochaine chose utile'}</span>
          </button>
          <div className="flex gap-2"><Btn onClick={() => act.focus(t)}>Commencer</Btn>{doable(d).length > 1 && <Btn kind="soft" onClick={() => setSkip((n) => n + 1)}>Autre chose</Btn>}</div>
        </>
      ) : <Btn kind="soft" className="w-full" onClick={act.writeHere}>Ajouter la suite</Btn>}
    </Card>
  )
}

const Photos = ({ ids }: { ids: string[] }) => (ids.length ? <div className="grid grid-cols-3 gap-2">{ids.slice(0, 3).map((id) => <div key={id} className="aspect-square overflow-hidden rounded-xl bg-bg-3 [&>img]:h-full [&>img]:max-h-none [&>img]:w-full [&>img]:border-0"><AttachmentView id={id} /></div>)}</div> : null)

function Thread({ d, now, act }: PartProps) {
  const t = openThreads(d)[0]
  const last = lastSession(d)
  const word = t && d.sessions.filter((s) => s.taskId === t.id && s.note).sort((a, b) => b.at.localeCompare(a.at))[0]?.note
  const days = last ? Math.max(0, Math.round((now.getTime() - Date.parse(last)) / 86_400_000)) : undefined
  return (
    <Card className="space-y-3.5 py-4">
      <HeroTitle>{t ? 'Reprendre où tu en étais' : 'Aucun fil pour l’instant'}</HeroTitle>
      <Photos ids={d.images} />
      {t ? (
        <>
          <button type="button" onClick={() => act.open(t)} className="block w-full text-left"><span className="block text-[16px] leading-snug font-semibold">{t.title}</span><span className="pj-sub block text-[13.5px]">{word?.split('\n')[0].slice(0, 120) || t.details?.split('\n')[0].slice(0, 120) || (days === undefined ? 'Pas encore de séance' : days === 0 ? 'Séance faite aujourd’hui' : 'Une petite séance suffit')}</span></button>
          <div className="flex gap-2"><Btn onClick={() => act.focus(t)}>Reprendre</Btn><Btn kind="soft" onClick={() => act.complete(t)}>Séance faite</Btn></div>
        </>
      ) : <p className="pj-sub text-[14px]">Un fil avance par séances, sans date de fin. Dans la fiche d’une tâche, choisis « Fil continu ».</p>}
    </Card>
  )
}

function Idea({ d, act }: PartProps) {
  const kept = keptThings(d)
  const over = d.project.status === 'done'
  const { start, end } = spanOf(d)
  return (
    <div className="space-y-6">
      <Card className="pt-4 pb-1">
        <HeroTitle right={kept.length > 3 ? `3 sur ${kept.length}` : undefined}>{kept.length || d.docs.length ? 'Ce que tu as gardé' : 'Une page blanche'}</HeroTitle>
        <div className={d.images.length ? 'mt-3' : ''}><Photos ids={d.images} /></div>
        {kept.length === 0 && <p className="pj-sub py-3 text-[14px]">{d.docs.length ? 'Tes documents sont juste en dessous.' : 'Un lien, une photo, une phrase : ajoute en bas ce qui te donne envie.'}</p>}
        {kept.slice(0, 3).map((k) => <Row key={k.id} icon={k.type === 'note' ? <IconNote width={20} height={20} /> : /^https?:/.test(k.title) ? <IconLink width={20} height={20} /> : <IconList width={20} height={20} />} title={k.title} sub={k.sub} onClick={() => act.push(k.type === 'note' ? { kind: 'note', id: k.id } : { kind: 'list', id: k.listId! })} />)}
      </Card>
      {!over && (
        <section aria-label="Par quoi commencer">
          <h2 className="mb-2.5 px-1 text-[19px] leading-tight font-bold tracking-tight">Par quoi commencer</h2>
          <Card className="pt-1 pb-4">
            {!start && !end && <Row title="Choisir une date" sub="Le projet remontera quand elle approche" onClick={act.settings} />}
            {!doable(d).length && <Row title="Ajouter une première tâche" sub="Il passera dans « En cours »" onClick={act.writeHere} />}
            <div className="flex gap-2 pt-3"><Btn onClick={() => act.jarvis(`Aide-moi à préparer « ${d.project.name} » : `)}>Voir avec Jarvis</Btn>{d.project.status !== 'active' && <Btn kind="soft" onClick={act.start}>Passer en cours</Btn>}</div>
          </Card>
        </section>
      )}
    </div>
  )
}
