import { useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { ListItem, ListItemKind } from '../../db/types'
import { Header, Button, Empty, SectionTitle } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { AttachmentView } from '../../ui/Attachment'
import { IconArrowUp } from '../../ui/icons'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { Related } from '../../ui/Related'
import { addListItem, clearDoneItems, deleteList, deleteListItem, promoteListItem, renameList, setListProject, toggleListItem, updateListItem } from '../../domain/actions'
import { domainOf, extractUrl } from '../../lib/text'
import { ProjectSelect } from '../../ui/ProjectSelect'

/** V0.28 : nature d'un élément de liste thématique. */
const KIND_ICON: Record<ListItemKind, string> = { item: '•', link: '🔗', place: '📍', photo: '🖼️', note: '📝', idea: '💡', product: '🎁', video: '🎬', book: '📚', event: '📅', recipe: '🍲', contact: '👤' }
const infoLine = (it: ListItem) => [it.info?.where, it.info?.address, it.info?.hours, it.info?.price, it.info?.when, it.info?.author].filter(Boolean).join(' · ')
const mapsOf = (it: ListItem) => (it.kind === 'place' ? `https://maps.apple.com/?q=${encodeURIComponent([it.text, it.info?.address ?? it.info?.where].filter(Boolean).join(', '))}` : undefined)

export function ListView({ id }: { id: string }) {
  const { pop, push } = useNav()
  const toast = useToast()
  const list = useLiveQuery(() => db.lists.get(id), [id])
  const items = useLiveQuery(() => db.listItems.where('listId').equals(id).filter((i) => !i.deletedAt).toArray(), [id], [] as ListItem[])
  const [text, setText] = useState('')
  const projects = useLiveQuery(() => db.projects.orderBy('order').filter((p) => !p.deletedAt).toArray(), [], [])
  const [menu, setMenu] = useState<ListItem | null>(null)
  const [edit, setEdit] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const open = items.filter((i) => !i.done).sort((a, b) => b.order - a.order)
  const done = items.filter((i) => i.done).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''))

  const add = async () => {
    const t = text.trim()
    if (!t) return
    await addListItem(id, t, { url: extractUrl(t) })
    setText('')
    inputRef.current?.focus() // garde le clavier ouvert pour enchaîner
  }

  const row = (it: ListItem) => (
    <div key={it.id} className="flex items-center gap-1 border-b border-line last:border-0">
      <button aria-label={it.done ? 'Décocher' : 'Cocher'} onClick={() => toggleListItem(it.id)} className="tap flex w-11 shrink-0 items-center justify-center">
        <span className={`flex h-[22px] w-[22px] items-center justify-center rounded-md border-2 ${it.done ? 'border-ok bg-ok text-white' : 'border-ink-3'}`}>{it.done && '✓'}</span>
      </button>
      <button className="min-w-0 flex-1 py-3 text-left" onClick={() => { setMenu(it); setEdit(it.text) }}>
        <span className={`block text-[16px] break-words ${it.done ? 'text-ink-3 line-through' : ''}`}>{it.kind && it.kind !== 'item' && <span aria-hidden className="mr-1.5">{KIND_ICON[it.kind]}</span>}{it.text}</span>
        {it.summary && !it.done && <span className="mt-0.5 line-clamp-3 block text-[13.5px] leading-snug text-ink-2">{it.summary}</span>}
        {infoLine(it) && !it.done && <span className="mt-0.5 block text-[12.5px] text-ink-3">{infoLine(it)}</span>}
        {it.url && it.text !== it.url && <span className="block truncate text-[12.5px] text-urg">{domainOf(it.url)}</span>}
        {it.promotedTaskId && !it.done && <span className="text-[12px] text-accent">en tâche</span>}
      </button>
      {it.attachmentId && <div className="pr-2"><AttachmentView id={it.attachmentId} compact /></div>}
    </div>
  )

  if (!list) return <Header title="Liste introuvable" onBack={pop} />
  return (
    <>
      <Header title={list.name} kicker={`${open.length} à faire`} onBack={pop} />
      <div className="px-4">
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); add() }}>
          <input ref={inputRef} className="field" placeholder={`Ajouter à ${list.name}…`} value={text} onChange={(e) => setText(e.target.value)} enterKeyHint="enter" />
          <Button variant="primary" type="submit" aria-label="Ajouter" disabled={!text.trim()}><IconArrowUp /></Button>
        </form>
        <div className="card mt-3 px-1">{open.length ? open.map(row) : <Empty>Liste vide.</Empty>}</div>
        {done.length > 0 && (
          <>
            <SectionTitle count={done.length} right={<button className="tap -my-3 text-[13px] text-ink-3" onClick={async () => toast.show('Cochés retirés', { undo: await clearDoneItems(id) })}>Vider</button>}>Cochés</SectionTitle>
            <div className="card px-1">{done.slice(0, 30).map(row)}</div>
          </>
        )}
        <Related type="list" id={id} />
        <label className="card mt-6 flex items-center gap-3 px-4 py-2.5">
          <span className="shrink-0 text-[14px] text-ink-2">Projet</span>
          <ProjectSelect projects={projects} value={list.projectId} onChange={(pid) => setListProject(id, pid)} />
        </label>
        <div className="mt-6 flex gap-5">
          <button className="text-[12.5px] text-ink-3" onClick={() => { const n = window.prompt('Nouveau nom', list.name); if (n?.trim()) renameList(id, n) }}>Renommer la liste</button>
          {!list.builtIn && <button className="text-[12.5px] text-imp" onClick={async () => { const undo = await deleteList(id); pop(); toast.show('Liste supprimée', { undo }) }}>Supprimer la liste</button>}
        </div>
      </div>
      <Sheet open={!!menu} onClose={() => setMenu(null)} title="Élément">
        {menu && (
          <div className="space-y-2 pb-2">
            <input className="field" value={edit} onChange={(e) => setEdit(e.target.value)} onBlur={() => edit.trim() && edit !== menu.text && updateListItem(menu.id, edit)} />
            {menu.summary && <p className="px-1 text-[14px] text-ink-2">{menu.summary}</p>}
            {infoLine(menu) && <p className="px-1 text-[13px] text-ink-3">{infoLine(menu)}</p>}
            {menu.url && <a className="block truncate px-1 text-[14px] text-urg" href={menu.url} target="_blank" rel="noreferrer">{menu.url}</a>}
            {mapsOf(menu) && <a className="block px-1 text-[14px] text-urg" href={mapsOf(menu)} target="_blank" rel="noreferrer">Ouvrir dans Plans ›</a>}
            {menu.noteId && <Button className="w-full" onClick={() => { setMenu(null); push({ kind: 'note', id: menu.noteId! }) }}>Voir la note</Button>}
            {menu.attachmentId && <AttachmentView id={menu.attachmentId} />}
            {menu.promotedTaskId ? (
              <Button className="w-full" onClick={() => { setMenu(null); push({ kind: 'task', id: menu.promotedTaskId! }) }}>Voir la tâche</Button>
            ) : (
              <Button variant="primary" className="w-full" onClick={async () => { setMenu(null); const r = await promoteListItem(menu.id); toast.show('Promu en tâche', { undo: r.undo, }) }}>Promouvoir en tâche</Button>
            )}
            <Button variant="ghost" className="w-full !text-[#ff3b30]" onClick={async () => { setMenu(null); toast.show('Supprimé', { undo: await deleteListItem(menu.id) }) }}>Supprimer</Button>
          </div>
        )}
      </Sheet>
    </>
  )
}
