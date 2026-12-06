import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Header, Button } from '../../ui/primitives'
import { IconChevron } from '../../ui/icons'
import { useNav } from '../../app/nav'
import { createList } from '../../domain/actions'

export function ListsView() {
  const { push } = useNav()
  const lists = useLiveQuery(async () => {
    const ls = await db.lists.orderBy('order').filter((l) => !l.deletedAt).toArray()
    return Promise.all(ls.map(async (l) => ({ ...l, open: await db.listItems.where('listId').equals(l.id).filter((i) => !i.done && !i.deletedAt).count() })))
  }, [], [])
  const [name, setName] = useState('')
  const [adding, setAdding] = useState(false)
  return (
    <>
      <Header title="Listes" kicker="Ajout rapide, promotion en tâche" />
      <div className="space-y-2 px-4">
        {lists.map((l) => (
          <button key={l.id} onClick={() => push({ kind: 'list', id: l.id })} className="card flex w-full items-center gap-3 px-4 py-4 text-left active:opacity-70">
            <span className="flex-1 text-[18px] font-semibold tracking-tight">{l.name}</span>
            <span className="num text-[15px] text-ink-2">{l.open}</span>
            <IconChevron className="text-ink-3" />
          </button>
        ))}
        {adding ? (
          <form className="flex gap-2 pt-2" onSubmit={async (e) => { e.preventDefault(); if (!name.trim()) return; const id = await createList(name); setName(''); setAdding(false); push({ kind: 'list', id }) }}>
            <input autoFocus className="field" placeholder="Nom de la liste" value={name} onChange={(e) => setName(e.target.value)} />
            <Button variant="primary" type="submit">Créer</Button>
          </form>
        ) : (
          <Button variant="ghost" className="w-full" onClick={() => setAdding(true)}>＋ Nouvelle liste</Button>
        )}
      </div>
    </>
  )
}
