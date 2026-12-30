import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { LIST_ITEM_KINDS, type ListItem, type ListItemKind, type ListTheme } from '../../db/types'
import { Header, Button, Empty, MoreHint, SectionTitle } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { AttachmentView, useAttachmentUrl } from '../../ui/Attachment'
import { IconArrowUp } from '../../ui/icons'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { Related } from '../../ui/Related'
import { addListItem, clearDoneItems, deleteList, deleteListItem, promoteListItem, renameList, setListProject, setListTheme, toggleListItem, updateListItem } from '../../domain/actions'
import { domainOf, extractUrl } from '../../lib/text'
import { ProjectSelect } from '../../ui/ProjectSelect'
import { addListFile, enrichListItem, sortItems, type ListSort } from '../../domain/lists/enrich'
import { saveNote } from '../../domain/actions'
import { THEMES, THEME_KEYS, guessTheme } from '../../domain/lists/browse'
import { ItemFields } from './ItemFields'
import { KIND_ICON, KIND_NAME } from './kinds'
import { startRecording, type Recording } from '../../lib/audio'
import { AiError } from '../../domain/jarvis/ai'
import { publishList, shareIsStale, shareUrl, unpublishList } from '../../domain/lists/share'
import { getSyncConfig } from '../../bridge/mailbox'

/** V0.28 : nature d'un élément de liste thématique. */
const SORT_NAME: Record<ListSort, string> = { recent: 'Récents', kind: 'Par type', alpha: 'A → Z', place: 'Par lieu' }
const infoLine = (it: ListItem) => [it.info?.where, it.info?.address, it.info?.hours, it.info?.price, it.info?.when, it.info?.author].filter(Boolean).join(' · ')
/** V0.48.1 : plus d'aperçu sous l'élément : une petite icône dit qu'un résumé, des infos ou une note attendent derrière le toucher. */
const hasDetails = (it: ListItem) => !!(it.summary || it.notes || infoLine(it) || it.noteId)
const mapsOf = (it: ListItem) => (it.kind === 'place' ? `https://maps.apple.com/?q=${encodeURIComponent([it.text, it.info?.address ?? it.info?.where].filter(Boolean).join(', '))}` : undefined)

export function ListView({ id, item }: { id: string; item?: string }) {
  const { pop, push } = useNav()
  const toast = useToast()
  const list = useLiveQuery(() => db.lists.get(id), [id])
  const items = useLiveQuery(() => db.listItems.where('listId').equals(id).filter((i) => !i.deletedAt).toArray(), [id], [] as ListItem[])
  const [text, setText] = useState('')
  const projects = useLiveQuery(() => db.projects.orderBy('order').filter((p) => !p.deletedAt).toArray(), [], [])
  const [menu, setMenu] = useState<ListItem | null>(null)
  // V1.00 : venu de la recherche des listes, l'élément trouvé s'ouvre tout de suite (une seule fois)
  const wanted = useRef(item)
  useEffect(() => {
    const it = wanted.current && items.find((i) => i.id === wanted.current)
    if (it) { wanted.current = undefined; setMenu(it) }
  }, [items])
  const inputRef = useRef<HTMLInputElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [accept, setAccept] = useState('image/*')
  const [filter, setFilter] = useState<ListItemKind | 'all'>('all')
  const [sort, setSort] = useState<ListSort>(() => (localStorage.getItem(`listSort:${id}`) as ListSort | null) ?? 'recent')
  const [rec, setRec] = useState<Recording | null>(null)
  const [reading, setReading] = useState<string[]>([])

  /** Fiche complétée par l'IA en arrière-plan (lien, photo, document, note vocale). */
  const enrich = async (itemId: string) => {
    setReading((r) => [...r, itemId])
    try { await enrichListItem(itemId) } catch (e) { toast.show(e instanceof AiError ? e.message : 'Analyse impossible pour l’instant') } finally { setReading((r) => r.filter((x) => x !== itemId)) }
  }
  const pickFile = (acc: string) => { setAccept(acc); setTimeout(() => fileRef.current?.click(), 0) }
  const onFiles = async (files: FileList | null) => {
    for (const f of Array.from(files ?? []).slice(0, 10)) void enrich(await addListFile(id, f, f.name))
    if (fileRef.current) fileRef.current.value = ''
  }
  const voice = async () => {
    if (rec) {
      setRec(null)
      const { blob } = await rec.stop()
      if (blob.size) void enrich(await addListFile(id, blob))
      return
    }
    try { setRec(await startRecording()) } catch (e) { toast.show(e instanceof Error ? e.message : 'Micro indisponible') }
  }
  const writeNote = async () => {
    const note = await saveNote({ title: `${list?.name ?? 'Liste'} · note`, body: '', ...(list?.projectId ? { projectId: list.projectId } : {}) })
    await addListItem(id, 'Note', { kind: 'note', noteId: note.id })
    push({ kind: 'note', id: note.id })
  }
  const noteTitles = useLiveQuery(async () => {
    const ids = items.map((i) => i.noteId).filter((x): x is string => !!x)
    return new Map((await db.notes.bulkGet(ids)).filter((n) => !!n).map((n) => [n!.id, n!.title]))
  }, [items], new Map<string, string>())
  // V0.30 : lien en lecture seule, remis à jour tout seul quelques secondes après un changement
  const [sharing, setSharing] = useState(false)
  const stale = list ? shareIsStale(list, items) : false
  useEffect(() => {
    if (!stale || !navigator.onLine) return
    const t = setTimeout(() => void publishList(id).catch(() => {}), 4000)
    return () => clearTimeout(t)
  }, [stale, id, items])
  const share = async () => {
    setSharing(true)
    try {
      const url = await publishList(id)
      if (navigator.share) await navigator.share({ title: list?.name, url }).catch(() => {})
      else { await navigator.clipboard.writeText(url).catch(() => {}); toast.show('Lien copié : lecture seule') }
    } catch (e) { toast.show(e instanceof Error ? e.message : 'Partage impossible') } finally { setSharing(false) }
  }
  const copyLink = async () => {
    const cfg = await getSyncConfig()
    if (!cfg || !list?.shareId) return
    const url = shareUrl(cfg.url, list.shareId)
    try { await navigator.clipboard.writeText(url); toast.show('Lien copié') } catch { toast.show(url) }
  }
  const stopSharing = async () => {
    if (!window.confirm('Arrêter le partage ? Le lien ne marchera plus.')) return
    try { await unpublishList(id); toast.show('Partage arrêté') } catch (e) { toast.show(e instanceof Error ? e.message : 'Retrait impossible') }
  }
  const kindsHere = LIST_ITEM_KINDS.filter((k) => items.some((i) => !i.done && (i.kind ?? 'item') === k))

  const open = sortItems(items.filter((i) => !i.done && (filter === 'all' || (i.kind ?? 'item') === filter)), sort)
  const done = items.filter((i) => i.done).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''))

  const add = async () => {
    const t = text.trim()
    if (!t) return
    const url = extractUrl(t)
    const itemId = await addListItem(id, t, url ? { url, kind: 'link' } : {})
    setText('')
    // Un lien est lu et résumé tout de suite (nom, type, résumé, adresse, horaires…)
    if (url) void enrich(itemId)
    inputRef.current?.focus() // garde le clavier ouvert pour enchaîner
  }

  const row = (it: ListItem) => (
    <div key={it.id} className="flex items-center gap-1 border-b border-line last:border-0">
      <button aria-label={it.done ? 'Décocher' : 'Cocher'} onClick={() => toggleListItem(it.id)} className="tap flex w-11 shrink-0 items-center justify-center">
        <span className={`flex h-[22px] w-[22px] items-center justify-center rounded-md border-2 ${it.done ? 'border-ok bg-ok text-white' : 'border-ink-3'}`}>{it.done && '✓'}</span>
      </button>
      <button className="min-w-0 flex-1 py-3 text-left" onClick={() => { setMenu(it) }}>
        <span className="flex items-start gap-1.5"><span className={`min-w-0 block wrap-anywhere text-[16px] break-words ${it.done ? 'text-ink-3 line-through' : ''}`}>{it.kind && it.kind !== 'item' && <span aria-hidden className="mr-1.5">{KIND_ICON[it.kind]}</span>}{(it.noteId && it.text === 'Note' && noteTitles.get(it.noteId)) || it.text}</span>{hasDetails(it) && <MoreHint className="mt-[6px]" />}</span>
        {it.url && it.text !== it.url && <span className="block wrap-anywhere text-[12.5px] text-urg">{domainOf(it.url)}</span>}
        {it.promotedTaskId && !it.done && <span className="text-[12px] text-accent">en tâche</span>}
        {reading.includes(it.id) && <span className="text-[12px] text-ink-3">Jarvis lit…</span>}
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
        <input ref={fileRef} type="file" accept={accept} multiple hidden onChange={(e) => onFiles(e.target.files)} />
        <div className="mt-2 grid grid-cols-4 gap-1.5 text-[13px]">
          <Button className="!px-1" onClick={() => pickFile('image/*')}>🖼️ Photo</Button>
          <Button className="!px-1" onClick={() => pickFile('application/pdf,image/*,.pdf,.doc,.docx,.txt')}>📄 Doc</Button>
          <Button className={`!px-1 ${rec ? '!bg-imp !text-white' : ''}`} onClick={voice}>{rec ? '■ Stop' : '🎙️ Vocal'}</Button>
          <Button className="!px-1" onClick={writeNote}>📝 Note</Button>
        </div>
        {items.length > 3 && (
          <div className="mt-3 flex items-center gap-1.5 overflow-x-auto pb-1 text-[13px]">
            <button className={`shrink-0 rounded-full px-3 py-1 ${filter === 'all' ? 'bg-accent text-accent-ink' : 'bg-bg-3'}`} onClick={() => setFilter('all')}>Tout</button>
            {kindsHere.length > 1 && kindsHere.map((k) => (
              <button key={k} className={`shrink-0 rounded-full px-3 py-1 ${filter === k ? 'bg-accent text-accent-ink' : 'bg-bg-3'}`} onClick={() => setFilter(filter === k ? 'all' : k)}>
                {KIND_ICON[k]} {KIND_NAME[k]} {items.filter((i) => !i.done && (i.kind ?? 'item') === k).length}
              </button>
            ))}
            <select className="ml-auto shrink-0 rounded-full bg-bg-3 px-2 py-1" value={sort} onChange={(e) => { const v = e.target.value as ListSort; setSort(v); localStorage.setItem(`listSort:${id}`, v) }} aria-label="Trier">
              {(Object.keys(SORT_NAME) as ListSort[]).map((k) => <option key={k} value={k}>{SORT_NAME[k]}</option>)}
            </select>
          </div>
        )}
        <div className="card mt-3 px-1">{open.length ? open.map(row) : <Empty>Liste vide. Ajoute un mot, un lien (Jarvis le lit et le résume), une photo, un document, une note vocale ou écrite.</Empty>}</div>
        {done.length > 0 && (
          <>
            <SectionTitle count={done.length} right={<button className="tap -my-3 text-[13px] text-ink-3" onClick={async () => toast.show('Cochés retirés', { undo: await clearDoneItems(id) })}>Vider</button>}>Cochés</SectionTitle>
            <div className="card px-1">{done.slice(0, 30).map(row)}</div>
          </>
        )}
        <Related type="list" id={id} />
        <div className="card mt-6 space-y-2 px-4 py-3">
          <p className="text-[14px] text-ink-2">
            {list.shareId ? <>Partagée en lecture seule{stale ? ' · mise à jour en attente' : ' · à jour'}</> : 'Partager en lecture seule'}
          </p>
          <p className="text-[12.5px] text-ink-3">Un lien que tout le monde peut ouvrir, sans compte, sans rien pouvoir changer. Texte, résumés, adresses et liens seulement : ni photos, ni documents, ni vocaux. Il suit tes modifications.</p>
          {list.shareId ? (
            <div className="grid grid-cols-3 gap-2 text-[13.5px]">
              <Button className="!px-1" disabled={sharing} onClick={share}>Envoyer</Button>
              <Button className="!px-1" onClick={copyLink}>Copier</Button>
              <Button className="!px-1 !text-imp" variant="ghost" onClick={stopSharing}>Arrêter</Button>
            </div>
          ) : <Button className="w-full" disabled={sharing} onClick={share}>{sharing ? 'Partage…' : 'Créer le lien'}</Button>}
        </div>
        <label className="card mt-3 flex items-center gap-3 px-4 py-2.5">
          <span className="shrink-0 text-[14px] text-ink-2">Projet</span>
          <ProjectSelect projects={projects} value={list.projectId} onChange={(pid) => setListProject(id, pid)} />
        </label>
        <label className="card mt-3 flex items-center gap-3 px-4 py-2.5">
          <span className="shrink-0 text-[14px] text-ink-2">Thème</span>
          <select className="field" value={list.theme ?? ''} onChange={(e) => setListTheme(id, (e.target.value || undefined) as ListTheme | undefined)}>
            <option value="">Automatique ({THEMES[guessTheme(list, projects.find((p) => p.id === list.projectId), items.filter((i) => !i.done))].name})</option>
            {THEME_KEYS.map((t) => <option key={t} value={t}>{THEMES[t].icon} {THEMES[t].name}</option>)}
          </select>
        </label>
        <div className="mt-6 flex gap-5">
          <button className="text-[12.5px] text-ink-3" onClick={() => { const n = window.prompt('Nouveau nom', list.name); if (n?.trim()) renameList(id, n) }}>Renommer la liste</button>
          {!list.builtIn && <button className="text-[12.5px] text-imp" onClick={async () => { const undo = await deleteList(id); pop(); toast.show('Liste supprimée', { undo }) }}>Supprimer la liste</button>}
        </div>
      </div>
      <Sheet open={!!menu} onClose={() => setMenu(null)} title="Élément">
        {menu && (
          <div className="space-y-2 pb-2">
            <ItemFields key={menu.id} item={menu} onChange={(patch) => setMenu((m) => (m ? { ...m, ...patch } : m))} />
            <div className="flex gap-1.5 overflow-x-auto pb-1 text-[12.5px]">
              {LIST_ITEM_KINDS.map((k) => (
                <button key={k} className={`shrink-0 rounded-full px-2.5 py-1 ${(menu.kind ?? 'item') === k ? 'bg-accent text-accent-ink' : 'bg-bg-3'}`} onClick={async () => { await updateListItem(menu.id, menu.text, { kind: k }); setMenu((m) => (m ? { ...m, kind: k } : m)) }}>{KIND_ICON[k]} {KIND_NAME[k]}</button>
              ))}
            </div>
            {infoLine(menu) && <p className="px-1 text-[13px] text-ink-3">{infoLine(menu)}</p>}
            {menu.url && /^https?:/i.test(menu.url) && <a className="flex min-h-11 items-center rounded-xl bg-bg-3 px-3.5 text-[15px] font-semibold text-accent" href={menu.url} target="_blank" rel="noreferrer">Ouvrir {domainOf(menu.url)} ↗</a>}
            {mapsOf(menu) && <a className="block px-1 text-[14px] text-urg" href={mapsOf(menu)} target="_blank" rel="noreferrer">Ouvrir dans Plans ›</a>}
            {menu.noteId && <Button className="w-full" onClick={() => { setMenu(null); push({ kind: 'note', id: menu.noteId! }) }}>Voir la note</Button>}
            {menu.attachmentId && <AttachmentView id={menu.attachmentId} />}
            {menu.attachmentId && (menu.kind === 'document' || menu.kind === 'video') && <DocLink id={menu.attachmentId} />}
            {(menu.url || menu.attachmentId || menu.text.length > 3) && (
              <Button className="w-full" onClick={() => { const m = menu; setMenu(null); void enrich(m.id) }}>{menu.summary ? 'Relire et résumer à nouveau' : 'Analyser et résumer'}</Button>
            )}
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

/** Ouvre un document joint (PDF, Word…) dans le lecteur de l'iPhone. */
function DocLink({ id }: { id: string }) {
  const { url } = useAttachmentUrl(id)
  return url ? <a className="block px-1 text-[14px] text-urg" href={url} target="_blank" rel="noreferrer">Ouvrir le document ›</a> : null
}
