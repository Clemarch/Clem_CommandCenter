import { useMemo, useRef, useState } from 'react'
import { addDays, addMonths, format, isSameDay, isSameMonth, startOfDay } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { Task } from '../../db/types'
import { EventBriefSheet } from './EventBriefSheet'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { Sheet } from '../../ui/Sheet'
import { levelColor } from '../../ui/primitives'
import { updateTask } from '../../domain/actions'
import { estimateMinutes, fmtDuration } from '../../domain/rules/plan'
import { isCritical } from '../../domain/rules/matrix'
import { blockBox, blocksOfDay, dropAt, eventOnDay, firstFree, GRID_END_H as END_H, gridStartHour, monthGrid, moveToDay, tasksOnDay, toSchedule, weekDays, type CalBlock } from '../../domain/rules/calendarView'
import type { CalEvent } from '../../domain/rules/dashboard'
import { isProgram, projectOfProgram } from '../../domain/program'
import { useDrag, type DragItem, type DropTarget } from './useDrag'
import { askJarvis } from '../jarvis/JarvisChat'

export type CalMode = 'day' | '3days' | 'week' | 'month'
const MODE_LABEL: Record<CalMode, string> = { day: 'Jour', '3days': '3 jours', week: 'Semaine', month: 'Mois' }
const threeDays = (d: Date) => [0, 1, 2].map((i) => addDays(d, i))
const KEY = 'cockpit.calMode'
const ymd = (d: Date) => format(d, 'yyyy-MM-dd')
const hm = (d: Date) => format(d, 'HH:mm')

const taskColor = (t?: Task) => (!t ? 'var(--c-ok)' : isCritical(t) ? 'var(--c-lv3)' : t.importance >= 2 ? levelColor(t.importance) : 'var(--c-accent)')

/**
 * Calendrier du Cockpit (V0.18) : jour, semaine, mois. Les tâches à heure précise, les deadlines et
 * l'agenda de l'iPhone au même endroit. Appui long sur une tâche pour la glisser vers un créneau libre
 * (ou un autre jour en vue mois) ; toucher un créneau vide pour y caler une tâche.
 */
export function CalendarView({ tasks, events, now }: { tasks: Task[]; events: CalEvent[]; now: Date }) {
  const { push } = useNav()
  const toast = useToast()
  const [mode, setModeState] = useState<CalMode>(() => (localStorage.getItem(KEY) as CalMode | null) ?? 'day')
  const setMode = (m: CalMode) => { setModeState(m); localStorage.setItem(KEY, m) }
  const [cursor, setCursor] = useState(() => startOfDay(now))
  const [slot, setSlot] = useState<Date | null>(null)
  const [eventId, setEventId] = useState<string | null>(null)
  // V0.51 : un moment du voyage ouvre son projet ; ce n'est pas un rendez-vous du Calendrier à préparer
  const openEvent = (id: string) => {
    if (!isProgram(id)) { setEventId(id); return }
    void projectOfProgram(id).then((p) => { if (p) push({ kind: 'project', id: p }) })
  }

  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks])
  const place = async (t: Task, patch: Partial<Task>, said: string) => {
    const undo = await updateTask(t.id, { ...patch, ...(t.status === 'drift' ? { status: 'active' as const } : {}) })
    toast.show(`${said} : ${t.title}`, { undo })
  }
  const onDrop = (item: DragItem, target: DropTarget) => {
    const t = byId.get(item.id)
    if (!t) return
    const day = new Date(`${target.day}T00:00`)
    if (target.kind === 'unschedule') { const d = startOfDay(day); d.setHours(9); void place(t, { dueAt: d.toISOString(), timed: undefined }, 'Dans la journée'); return }
    if (target.minutes === undefined) { void place(t, moveToDay(t, day), `Déplacée au ${format(day, 'EEEE d', { locale: fr })}`); return }
    const at = dropAt(day, target.minutes)
    void place(t, { dueAt: at.toISOString(), timed: true }, `Calée ${format(at, "EEE d 'à' HH:mm", { locale: fr })}`)
  }
  const { bind, ghost, drag } = useDrag(onDrop)
  const resize = (id: string, minutes: number) => { const t = byId.get(id); if (t) void place(t, { durationMin: minutes }, `Durée ${fmtDuration(minutes)}`) }

  const step = (n: number) => setCursor((c) => (mode === 'month' ? addMonths(c, n) : addDays(c, mode === 'week' ? 7 * n : mode === '3days' ? 3 * n : n)))
  const title = mode === 'day' ? format(cursor, 'EEEE d MMMM', { locale: fr })
    : mode === 'week' ? (() => { const w = weekDays(cursor); return `${format(w[0], 'd MMM', { locale: fr })} – ${format(w[6], 'd MMM', { locale: fr })}` })()
    : mode === '3days' ? `${format(cursor, 'EEE d', { locale: fr })} – ${format(addDays(cursor, 2), 'EEE d MMM', { locale: fr })}`
    : format(cursor, 'MMMM yyyy', { locale: fr })
  const tray = toSchedule(tasks, mode === 'day' ? cursor : now, now)

  return (
    <div className="mt-4">
      <div className="segmented">
        {(['day', '3days', 'week', 'month'] as const).map((m) => <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>{MODE_LABEL[m]}</button>)}
      </div>
      <div className="mt-2.5 flex items-center gap-1">
        <button className="tap -ml-2 flex items-center justify-center text-[22px] text-accent" aria-label="Précédent" onClick={() => step(-1)}>‹</button>
        <button className="min-w-0 flex-1 wrap-anywhere text-center text-[16px] font-semibold first-letter:uppercase" onClick={() => setCursor(startOfDay(now))}>{title}</button>
        <button className="tap -mr-2 flex items-center justify-center text-[22px] text-accent" aria-label="Suivant" onClick={() => step(1)}>›</button>
      </div>
      {!isSameDay(cursor, now) && <div className="text-center"><button className="text-[13px] font-semibold text-accent" onClick={() => setCursor(startOfDay(now))}>Revenir à aujourd’hui</button></div>}

      {/* Tâches à caler : appui long puis glisser dans la grille */}
      {mode !== 'month' && (
        <div className="sticky z-10 -mx-4 mt-2 px-4 py-2" style={{ top: 'var(--top)', background: 'color-mix(in srgb, var(--c-bg-0) 92%, transparent)', WebkitBackdropFilter: 'blur(12px)', backdropFilter: 'blur(12px)' }} data-drop-day={ymd(cursor)} data-drop-kind="unschedule">
          <div className="mb-1 flex items-baseline justify-between px-1">
            <span className="kicker !text-[11.5px]">À caler {tray.length ? `· ${tray.length}` : ''}</span>
            <button className="text-[12.5px] font-semibold text-accent" onClick={() => void askJarvis(isSameDay(cursor, now) ? 'organise ma journée' : `fais-moi un plan pour ${format(cursor, 'EEEE d MMMM', { locale: fr })}`)}>Jarvis, organise ›</button>
          </div>
          {tray.length ? (
            <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-0.5">
              {tray.map((t) => (
                <button key={t.id} {...bind({ id: t.id, title: t.title, color: taskColor(t) })} onClick={() => push({ kind: 'task', id: t.id })}
                  className={`max-w-[60vw] shrink-0 rounded-2xl border px-3 py-1.5 text-left text-[13.5px] leading-snug wrap-anywhere ${drag?.item.id === t.id ? 'opacity-40' : ''}`} style={{ ...bind({ id: t.id, title: t.title }).style, borderColor: taskColor(t), background: `color-mix(in srgb, ${taskColor(t)} 10%, transparent)` }}>
                  {t.title}
                </button>
              ))}
            </div>
          ) : <p className="px-1 text-[12.5px] text-ink-3">Rien à caler. Appui long sur une tâche de la grille pour la déplacer.</p>}
        </div>
      )}

      {mode === 'day' && <DayGrid days={[cursor]} tasks={tasks} events={events} now={now} bind={bind} dragId={drag?.item.id} hover={drag?.target} onOpen={(id) => push({ kind: 'task', id })} onSlot={setSlot} onResize={resize} onEvent={openEvent} />}
      {mode === '3days' && <DayGrid days={threeDays(cursor)} tasks={tasks} events={events} now={now} bind={bind} dragId={drag?.item.id} hover={drag?.target} onOpen={(id) => push({ kind: 'task', id })} onSlot={setSlot} onResize={resize} onEvent={openEvent} onDay={(d) => { setCursor(d); setMode('day') }} />}
      {mode === 'week' && <DayGrid days={weekDays(cursor)} tasks={tasks} events={events} now={now} bind={bind} dragId={drag?.item.id} hover={drag?.target} onOpen={(id) => push({ kind: 'task', id })} onSlot={setSlot} onResize={resize} onEvent={openEvent} onDay={(d) => { setCursor(d); setMode('day') }} />}
      {mode === 'month' && <MonthGrid month={cursor} tasks={tasks} events={events} now={now} bind={bind} dragId={drag?.item.id} hover={drag?.target} onDay={(d) => { setCursor(d); setMode('day') }} />}
      {mode === 'month' && <p className="mt-2 px-1 text-[12.5px] text-ink-3">Appui long sur une tâche pour la changer de jour ; touche un jour pour le voir en détail.</p>}

      <EventBriefSheet id={eventId} onClose={() => setEventId(null)} />
      <SlotSheet at={slot} tasks={tasks} now={now} onClose={() => setSlot(null)} onPick={(t) => { const at = slot!; setSlot(null); void place(t, { dueAt: at.toISOString(), timed: true }, `Calée ${format(at, "EEE d 'à' HH:mm", { locale: fr })}`) }} />
      {ghost}
    </div>
  )
}

type Bind = ReturnType<typeof useDrag>['bind']

function DayGrid({ days, tasks, events, now, bind, dragId, hover, onOpen, onSlot, onDay, onResize, onEvent }: {
  days: Date[]; tasks: Task[]; events: CalEvent[]; now: Date; bind: Bind; dragId?: string; hover?: DropTarget | null
  onOpen: (id: string) => void; onSlot: (d: Date) => void; onDay?: (d: Date) => void; onResize?: (id: string, minutes: number) => void; onEvent?: (id: string) => void
}) {
  const week = days.length > 1
  /** 7 colonnes : texte minuscule ; 3 colonnes : lisible sur iPhone. */
  const tiny = days.length > 3
  const gridCols = { gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }
  const PPM = week ? 0.75 : 1 // pixels par minute
  const cols = days.map((d) => ({ day: d, ...blocksOfDay(tasks, events, d) }))
  const START_H = gridStartHour(cols.flatMap((c) => c.blocks))
  const height = (END_H - START_H) * 60 * PPM
  const top = (d: Date) => (d.getHours() * 60 + d.getMinutes() - START_H * 60) * PPM
  return (
    <div className="mt-2">
      {week && (
        <div className="ml-9 grid gap-px text-center" style={gridCols}>
          {days.map((d) => (
            <button key={ymd(d)} onClick={() => onDay?.(d)} className={`rounded-lg py-1 text-[11.5px] ${isSameDay(d, now) ? 'bg-accent font-bold text-accent-ink' : 'text-ink-2'}`}>
              {format(d, tiny ? 'EEEEE' : 'EEE', { locale: fr }).toUpperCase()}<br /><span className="num text-[14px] font-semibold">{format(d, 'd')}</span>
            </button>
          ))}
        </div>
      )}
      {/* Journée entière et tâches « dans la journée » */}
      {cols.some((c) => c.allDay.length || c.dated.length) && (
        <div className={week ? 'mt-1 ml-9 grid gap-px' : 'mt-1 flex flex-wrap gap-1.5'} style={week ? gridCols : undefined}>
          {cols.map((c) => (
            <div key={ymd(c.day)} className={week ? 'min-w-0 space-y-0.5' : 'contents'}>
              {c.allDay.map((e) => <span key={e.id} className="block rounded-md px-1.5 py-0.5 text-[11.5px] leading-tight font-semibold wrap-anywhere" style={{ background: 'color-mix(in srgb, var(--c-ok) 18%, transparent)', color: 'var(--c-ok)' }}>📅 {e.title}</span>)}
              {c.dated.map((t) => (
                <button key={t.id} {...bind({ id: t.id, title: t.title, color: taskColor(t) })} onClick={() => onOpen(t.id)} className={`block max-w-full rounded-md border px-1.5 py-0.5 text-left text-[12px] leading-tight wrap-anywhere ${dragId === t.id ? 'opacity-40' : ''}`} style={{ ...bind({ id: t.id, title: t.title }).style, borderColor: taskColor(t) }}>
                  {week ? t.title : `☐ ${t.title}`}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      <div className="relative mt-2 flex">
        {/* Heures */}
        <div className="relative w-9 shrink-0" style={{ height }}>
          {Array.from({ length: END_H - START_H }, (_, i) => (
            <span key={i} className="num absolute -translate-y-1/2 text-[10.5px] text-ink-3" style={{ top: i * 60 * PPM }}>{START_H + i}h</span>
          ))}
        </div>
        <div className="relative grid flex-1 gap-px" style={gridCols}>
          {cols.map((c) => {
            const hoverHere = hover && hover.day === ymd(c.day) && hover.minutes !== undefined && dragId
            const hoverTop = hoverHere ? Math.round(hover!.minutes! / 15) * 15 : 0
            const dragged = dragId ? tasks.find((t) => t.id === dragId) : undefined
            return (
              <div key={ymd(c.day)} className="relative rounded-md" style={{ height, background: isSameDay(c.day, now) && week ? 'color-mix(in srgb, var(--c-accent) 5%, transparent)' : undefined }}
                data-drop-day={ymd(c.day)} data-drop-start={START_H * 60} data-drop-ppm={PPM}
                onClick={(e) => {
                  if (e.target !== e.currentTarget) return
                  const r = e.currentTarget.getBoundingClientRect()
                  onSlot(dropAt(c.day, START_H * 60 + (e.clientY - r.top) / PPM - 15))
                }}>
                {Array.from({ length: END_H - START_H }, (_, i) => <div key={i} className="pointer-events-none absolute inset-x-0 border-t border-line" style={{ top: i * 60 * PPM }} />)}
                {c.blocks.map((b) => <Block key={b.key} b={b} {...blockBox(b, START_H, PPM, week ? 16 : 22)} compact={week} tiny={tiny} ppm={PPM} bind={bind} dragging={dragId === b.id} onOpen={onOpen} onResize={onResize} onEvent={onEvent} />)}
                {hoverHere && (
                  <div className="pointer-events-none absolute inset-x-0.5 rounded-md border-2 border-dashed" style={{ top: (hoverTop - START_H * 60) * PPM, height: (dragged ? estimateMinutes(dragged) : 30) * PPM, borderColor: 'var(--c-accent)', background: 'color-mix(in srgb, var(--c-accent) 12%, transparent)' }}>
                    <span className="num ml-1 text-[11px] font-semibold text-accent">{String(Math.floor(hoverTop / 60)).padStart(2, '0')}:{String(hoverTop % 60).padStart(2, '0')}</span>
                  </div>
                )}
                {isSameDay(c.day, now) && now.getHours() >= START_H && (
                  <div className="pointer-events-none absolute inset-x-0 z-[1] h-[2px] bg-[#ff3b30]" style={{ top: top(now) }}><span className="absolute -top-[3px] -left-1 h-2 w-2 rounded-full bg-[#ff3b30]" /></div>
                )}
              </div>
            )
          })}
        </div>
      </div>
      {!week && <FreeHint day={days[0]} blocks={cols[0].blocks} now={now} onSlot={onSlot} />}
    </div>
  )
}

function Block({ b, top, height, compact, tiny, ppm, bind, dragging, onOpen, onResize, onEvent }: {
  b: CalBlock; top: number; height: number; compact: boolean; tiny?: boolean; ppm: number; bind: Bind; dragging: boolean
  onOpen: (id: string) => void; onResize?: (id: string, minutes: number) => void; onEvent?: (id: string) => void
}) {
  // Étirer le bloc par sa poignée du bas : la durée change par quarts d'heure (V0.19)
  const [extra, setExtra] = useState(0)
  const rs = useRef<{ y0: number; base: number } | null>(null)
  const baseMin = Math.round((b.end.getTime() - b.start.getTime()) / 60_000)
  const snap = (dy: number) => Math.max(15, Math.round((baseMin + dy / ppm) / 15) * 15) - baseMin
  const h = extra ? Math.max(16, (baseMin + extra) * ppm) : height
  const color = b.kind === 'event' ? 'var(--c-ok)' : b.kind === 'deadline' ? 'var(--c-lv3)' : taskColor(b.task)
  const width = `calc(${100 / b.lanes}% - 2px)`
  const left = `calc(${(100 / b.lanes) * b.lane}% + 1px)`
  const style = { top, height: h, width, left, background: `color-mix(in srgb, ${color} ${b.kind === 'event' ? 16 : 20}%, var(--c-bg-1))`, borderLeft: `3px solid ${color}` }
  const small = !compact && h < 36 // une demi-heure : deux petites lignes plutôt qu'une
  const line = tiny ? 12 : small ? 13 : compact ? 14 : 16
  const body = (
    // Le titre prend toutes les lignes que la durée du bloc permet ; au-delà, coupé net entre deux lignes, sans « … »
    <span className={`block overflow-hidden hyphens-auto ${b.lanes === 1 ? 'wrap-anywhere' : ''}`} style={{ lineHeight: `${line}px`, maxHeight: Math.max(1, Math.floor((h - 4) / line)) * line }}>
      <span className={`block font-semibold ${tiny ? 'text-[10.5px]' : compact ? 'text-[12px]' : small ? 'text-[11.5px]' : 'text-[13px]'}`}>{b.kind === 'deadline' ? '⚑ ' : ''}{b.title}</span>
      {!compact && !small && <span className="block text-[11.5px] text-ink-2">{b.kind === 'deadline' ? `limite ${hm(b.end)}` : `${hm(b.start)}–${hm(b.end)}`}{b.where ? ` · ${b.where}` : ''}{b.calendar ? ` · ${b.calendar}` : ''}</span>}
    </span>
  )
  if (b.kind === 'event') return <button type="button" onClick={() => onEvent?.(b.id)} className="absolute flex flex-col justify-start overflow-hidden rounded-md px-1.5 py-0.5 text-left" style={style} title={b.title}>{body}</button>
  const d = bind({ id: b.id, title: b.title, color })
  return (
    <button {...d} onClick={() => onOpen(b.id)} className={`absolute flex flex-col justify-start overflow-hidden rounded-md px-1.5 py-0.5 text-left ${dragging ? 'opacity-40' : ''} ${extra ? 'z-[2] ring-2 ring-[var(--c-accent)]' : ''}`} style={{ ...style, ...d.style, height: h }}>
      {body}
      {extra !== 0 && <span className="num absolute right-1 bottom-2 rounded bg-[var(--c-bg-1)] px-1 text-[11px] font-semibold text-accent">{fmtDuration(baseMin + extra)}</span>}
      {b.kind === 'task' && onResize && !tiny && h >= 34 && (
        <span role="slider" aria-label="Étirer pour changer la durée" aria-valuenow={baseMin + extra}
          className="absolute inset-x-0 bottom-0 flex h-3.5 cursor-ns-resize items-end justify-center" style={{ touchAction: 'none' }}
          onClick={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); rs.current = { y0: e.clientY, base: baseMin } }}
          onPointerMove={(e) => { if (rs.current) setExtra(snap(e.clientY - rs.current.y0)) }}
          onPointerUp={(e) => { e.stopPropagation(); const x = extra; rs.current = null; setExtra(0); if (x) onResize(b.id, baseMin + x) }}
          onPointerCancel={() => { rs.current = null; setExtra(0) }}>
          <span className="mb-0.5 h-[3px] w-6 rounded-full bg-[var(--c-ink-3)] opacity-60" />
        </span>
      )}
    </button>
  )
}

/** Sous la journée : le prochain créneau libre, en un toucher. */
function FreeHint({ day, blocks, now, onSlot }: { day: Date; blocks: CalBlock[]; now: Date; onSlot: (d: Date) => void }) {
  const free = firstFree(blocks, day, now, 60)
  if (!free) return null
  return <button className="mt-2 w-full rounded-xl bg-bg-2 px-3 py-2.5 text-left text-[14px]" onClick={() => onSlot(free)}><span className="text-ink-3">Prochain créneau libre d’1 h : </span><span className="font-semibold text-accent">{format(free, "EEE d 'à' HH:mm", { locale: fr })} ›</span></button>
}

function MonthGrid({ month, tasks, events, now, bind, dragId, hover, onDay }: { month: Date; tasks: Task[]; events: CalEvent[]; now: Date; bind: Bind; dragId?: string; hover?: DropTarget | null; onDay: (d: Date) => void }) {
  const weeks = monthGrid(month)
  return (
    <div className="mt-2">
      <div className="grid grid-cols-7 text-center text-[11px] font-semibold text-ink-3">{['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((d, i) => <span key={i}>{d}</span>)}</div>
      <div className="mt-1 grid grid-cols-7 gap-px overflow-hidden rounded-xl bg-line">
        {weeks.flat().map((d) => {
          const list = tasksOnDay(tasks, d)
          const evs = events.filter((e) => eventOnDay(e, d))
          const isHover = hover?.day === ymd(d) && dragId
          return (
            <div key={ymd(d)} data-drop-day={ymd(d)} onClick={(e) => { if ((e.target as HTMLElement).closest('button')) return; onDay(d) }}
              className={`min-h-[78px] p-1 ${isSameMonth(d, month) ? 'bg-bg-1' : 'bg-bg-0 opacity-60'}`} style={isHover ? { background: 'color-mix(in srgb, var(--c-accent) 18%, var(--c-bg-1))' } : undefined}>
              <div className={`num mx-auto mb-0.5 flex h-5 w-5 items-center justify-center rounded-full text-[12px] ${isSameDay(d, now) ? 'bg-accent font-bold text-accent-ink' : 'text-ink-2'}`}>{format(d, 'd')}</div>
              {list.slice(0, 3).map((t) => (
                <button key={t.id} {...bind({ id: t.id, title: t.title, color: taskColor(t) })} onClick={() => onDay(d)} className={`mb-px block max-h-[36px] w-full overflow-hidden rounded px-0.5 text-left text-[10px] leading-[12px] hyphens-auto wrap-anywhere ${dragId === t.id ? 'opacity-40' : ''}`} style={{ ...bind({ id: t.id, title: t.title }).style, background: `color-mix(in srgb, ${taskColor(t)} 18%, transparent)` }}>{t.title}</button>
              ))}
              {list.length > 3 && <div className="text-[10px] text-ink-3">+{list.length - 3}</div>}
              {evs.length > 0 && <div className="mt-0.5 flex gap-0.5">{evs.slice(0, 4).map((e) => <span key={e.id + e.start} className="h-1.5 w-1.5 rounded-full" style={{ background: 'var(--c-ok)' }} />)}</div>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** Créneau touché : on y cale une tâche à caler (ou n'importe quelle tâche ouverte). */
function SlotSheet({ at, tasks, now, onClose, onPick }: { at: Date | null; tasks: Task[]; now: Date; onClose: () => void; onPick: (t: Task) => void }) {
  const [q, setQ] = useState('')
  if (!at) return null
  const first = toSchedule(tasks, at, now, 8)
  const n = q.trim().toLowerCase()
  const others = tasks.filter((t) => t.kind === 'task' && !first.includes(t) && (!n || t.title.toLowerCase().includes(n))).slice(0, n ? 12 : 6)
  const shown = n ? first.filter((t) => t.title.toLowerCase().includes(n)) : first
  return (
    <Sheet open onClose={() => { setQ(''); onClose() }} title={`Caler ${format(at, "EEEE d 'à' HH:mm", { locale: fr })}`}>
      <input className="field" placeholder="Chercher une tâche…" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="mt-2 space-y-1.5 pb-2">
        {[...shown, ...others].map((t) => (
          <button key={t.id} onClick={() => { setQ(''); onPick(t) }} className="flex w-full items-center gap-2 rounded-xl border border-line bg-bg-2 px-3 py-2.5 text-left">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: taskColor(t) }} />
            <span className="min-w-0 flex-1 wrap-anywhere text-[14.5px]">{t.title}</span>
            <span className="num shrink-0 text-[12px] text-ink-3">{estimateMinutes(t)} min</span>
          </button>
        ))}
        {!shown.length && !others.length && <p className="px-1 text-[13.5px] text-ink-3">Aucune tâche ouverte.</p>}
      </div>
    </Sheet>
  )
}
