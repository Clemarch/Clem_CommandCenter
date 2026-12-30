/** Les listes thématiques (V0.29), à côté des projets. V1.00 : cherchées, filtrées par thème et rangées, pour en retrouver une parmi des centaines. */
import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { ListItem, ListTheme } from '../../db/types'
import { useNow } from '../../app/lifecycle'
import { useNav } from '../../app/nav'
import { getBrowsing, setBrowsing, type Browsing } from '../../app/pane'
import { createList } from '../../domain/actions'
import { buildCards, groupCards, ORDER_NAME, searchLists, THEMES, type ListCard, type ListGroup, type ListHit, type ListOrder } from '../../domain/lists/browse'
import { AttachmentView } from '../../ui/Attachment'
import { Button, Empty } from '../../ui/primitives'
import { IconChevron, IconSearch } from '../../ui/icons'
import { KIND_ICON } from '../lists/kinds'
import { projectColor } from '../projectColor'

/** Au-delà, l'écran par thème ne montre que le début de chacun : tous les thèmes restent à portée de pouce. */
const FEW = 12
const PREVIEW = 4
/** Éléments montrés sous une liste trouvée par son contenu. */
const FOUND = 3
const MAX_HITS = 60
const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`

export function ListsPane({ adding, onAdded }: { adding: boolean; onAdded: () => void }) {
  const { push } = useNav()
  const now = useNow()
  const [name, setName] = useState('')
  const [{ q, theme }, setState] = useState<Browsing>(getBrowsing)
  const browse = (b: Browsing) => { setBrowsing(b); setState(b) }
  const [order, setOrder] = useState<ListOrder>(() => { const o = localStorage.getItem('lists:order'); return o && o in ORDER_NAME ? (o as ListOrder) : 'theme' })
  const cards = useLiveQuery(async () => buildCards(...(await Promise.all([db.lists.toArray(), db.listItems.toArray(), db.projects.toArray()]))), [])
  const themes = useMemo(() => groupCards(cards ?? [], 'theme', new Date()), [cards])
  // Un thème dont la dernière liste est partie ne laisse pas un écran vide
  const picked = theme && themes.some((g) => g.theme === theme) ? theme : undefined
  const inTheme = useMemo(() => (cards ?? []).filter((c) => !picked || c.theme === picked), [cards, picked])
  const hits = useMemo(() => searchLists(inTheme, q), [inTheme, q])
  const searching = q.trim() !== ''
  const pickTheme = (t?: ListTheme) => { browse({ q, theme: t }); window.scrollTo(0, 0) }
  const open = (id: string, item?: string) => push({ kind: 'list', id, ...(item ? { item } : {}) })
  const [mark, setMark] = useState<HTMLDivElement | null>(null)
  const [stuck, setStuck] = useState(false)
  useEffect(() => {
    if (!mark) return
    const look = () => setStuck(mark.getBoundingClientRect().top < mark.nextElementSibling!.getBoundingClientRect().top)
    look()
    window.addEventListener('scroll', look, { passive: true })
    return () => window.removeEventListener('scroll', look)
  }, [mark])
  if (!cards) return null
  const short = order === 'theme' && !picked && cards.length > FEW
  return (
    <>
      {adding && (
        <form className="mb-3 flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (!name.trim()) return; const id = await createList(name); onAdded(); push({ kind: 'list', id }) }}>
          <input autoFocus className="field" placeholder="Nom de la liste" value={name} onChange={(e) => setName(e.target.value)} />
          <Button variant="primary" type="submit">Créer</Button>
        </form>
      )}
      <div ref={setMark} aria-hidden />
      {/* Reste en haut pendant le défilement ; opaque seulement là, pour ne pas couper le halo du fond au repos */}
      <div className={`sticky top-[var(--top)] z-20 -mx-4 px-4 pt-1 pb-2 ${stuck ? 'bg-bg-0' : ''}`}>
        <label className="relative block">
          <IconSearch className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" width={18} height={18} />
          <input type="search" className="field !pl-9" aria-label="Rechercher dans les listes" placeholder="Une liste, ou ce qu’elle contient" value={q} onChange={(e) => browse({ q: e.target.value, theme })} />
        </label>
        {themes.length > 1 && (
          <div className="-mx-4 mt-2 flex gap-1.5 overflow-x-auto px-4" role="group" aria-label="Thèmes">
            <Chip on={!picked} onClick={() => pickTheme()}>Toutes <span className="num">{cards.length}</span></Chip>
            {themes.map((g) => <Chip key={g.key} on={picked === g.theme} onClick={() => pickTheme(picked === g.theme ? undefined : g.theme)}>{THEMES[g.theme!].icon} {g.title} <span className="num">{g.cards.length}</span></Chip>)}
          </div>
        )}
      </div>
      {searching ? (
        <Results hits={hits} onOpen={open} theme={picked} onEverywhere={() => pickTheme()} />
      ) : (
        <>
          <label className="flex min-h-11 items-center justify-end gap-1 px-1 text-[14px] text-ink-2">
            Ranger :
            <select className="min-h-11 bg-transparent font-semibold text-accent" value={order} onChange={(e) => { const o = e.target.value as ListOrder; setOrder(o); localStorage.setItem('lists:order', o) }}>
              {(Object.keys(ORDER_NAME) as ListOrder[]).map((o) => <option key={o} value={o}>{ORDER_NAME[o]}</option>)}
            </select>
          </label>
          {cards.length === 0 && <Empty>Pas encore de liste. Touche + pour créer la première.</Empty>}
          {groupCards(inTheme, order, now).map((g) => <Section key={g.key} g={g} order={order} short={short} onOpen={open} onAll={() => pickTheme(g.theme)} />)}
          <p className="mt-4 px-1 text-[13px] text-ink-2">Une liste garde tout ce que tu veux retrouver : lieux, liens, photos, documents, notes. Jarvis y range ce que tu lui partages.</p>
        </>
      )}
    </>
  )
}

const Chip = ({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) => (
  <button type="button" aria-pressed={on} onClick={onClick} className={`min-h-11 shrink-0 rounded-full px-3.5 text-[14px] ${on ? 'bg-accent text-accent-ink' : 'bg-bg-3 text-ink-2'}`}>{children}</button>
)

function Section({ g, order, short, onOpen, onAll }: { g: ListGroup; order: ListOrder; short: boolean; onOpen: (id: string) => void; onAll: () => void }) {
  // Une seule liste de plus que l'aperçu : la montrer prend moins de place que d'annoncer qu'elle existe
  const cut = short && g.cards.length > PREVIEW + 1
  return (
    <section aria-label={g.title} className="cv-auto -mx-4 px-4 pb-5">
      <h2 className="mb-1.5 px-1 text-[17px] font-bold tracking-tight">{g.theme && <span aria-hidden>{THEMES[g.theme].icon} </span>}{g.title} <span className="num text-[14px] font-medium text-ink-2">{g.cards.length}</span></h2>
      <div className="card divide-y divide-line overflow-hidden">
        {(cut ? g.cards.slice(0, PREVIEW) : g.cards).map((c) => <Row key={c.list.id} c={c} project={order !== 'project'} onOpen={() => onOpen(c.list.id)} />)}
        {cut && <button type="button" onClick={onAll} className="flex min-h-11 w-full items-center px-4 text-left text-[15px] font-semibold text-accent active:opacity-70">Voir les {g.cards.length} listes</button>}
      </div>
    </section>
  )
}

function Row({ c, project = true, onOpen }: { c: ListCard; project?: boolean; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex w-full items-center gap-3 px-4 py-2.5 text-left active:opacity-70">
      <span className="min-w-0 flex-1">
        <span className="block wrap-anywhere text-[16px] leading-tight font-semibold tracking-tight">{c.list.name}</span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2.5 text-[13px] leading-snug text-ink-2">
          <span className="num">{c.items.length ? plural(c.items.length, 'élément') : 'Vide'}{c.kinds.length > 0 && ` · ${c.kinds.map(([k, n]) => `${KIND_ICON[k]}${n}`).join(' ')}`}</span>
          {project && c.project && (
            <span className="flex min-w-0 items-center gap-1.5">
              <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: projectColor(c.project.id) }} />
              <span className="sr-only">Projet : </span>
              <span className="min-w-0 wrap-anywhere">{c.project.emoji ? `${c.project.emoji} ` : ''}{c.project.name}</span>
            </span>
          )}
        </span>
      </span>
      {c.photo && <AttachmentView id={c.photo} compact />}
      <IconChevron width={16} height={16} className="shrink-0 text-ink-3" />
    </button>
  )
}

/** Les listes trouvées par leur nom d'abord, puis celles dont un élément correspond, avec cet élément dessous. */
function Results({ hits, onOpen, theme, onEverywhere }: { hits: ListHit[]; onOpen: (id: string, item?: string) => void; theme?: ListTheme; onEverywhere: () => void }) {
  const shown = hits.slice(0, MAX_HITS)
  return (
    <div className="mt-2">
      <p role="status" className="mb-1.5 px-1 text-[14px] text-ink-2">{hits.length ? plural(hits.length, 'liste') : 'Aucune liste ne correspond'}{theme ? ` dans ${THEMES[theme].name}` : ''}{hits.length ? '' : '.'}</p>
      {shown.length > 0 && (
        <div className="card divide-y divide-line overflow-hidden">
          {shown.map(({ card, items }) => (
            <div key={card.list.id}>
              <Row c={card} onOpen={() => onOpen(card.list.id)} />
              {items.slice(0, FOUND).map((i) => <Found key={i.id} item={i} onOpen={() => onOpen(card.list.id, i.id)} />)}
              {items.length > FOUND && <p className="px-4 pb-2.5 pl-8 text-[13px] text-ink-2">et {plural(items.length - FOUND, 'autre')} dans cette liste</p>}
            </div>
          ))}
        </div>
      )}
      {hits.length > MAX_HITS && <p className="mt-2 px-1 text-[13px] text-ink-2">Les {MAX_HITS} premières sont affichées. Ajoute un mot pour préciser.</p>}
      {theme && <Button variant="tinted" className="mt-3 w-full" onClick={onEverywhere}>Chercher dans toutes les listes</Button>}
    </div>
  )
}

const Found = ({ item, onOpen }: { item: ListItem; onOpen: () => void }) => (
  <button type="button" onClick={onOpen} className="flex min-h-11 w-full items-center gap-2 py-1.5 pr-4 pl-8 text-left text-[15px] active:opacity-70">
    <span aria-hidden className="shrink-0">{KIND_ICON[item.kind ?? 'item']}</span>
    <span className="min-w-0">
      <span className="block wrap-anywhere text-accent">{item.text}</span>
      {(item.info?.price || item.info?.where) && <span className="block wrap-anywhere text-[13px] text-ink-2">{[item.info.price, item.info.where].filter(Boolean).join(' · ')}</span>}
    </span>
  </button>
)
