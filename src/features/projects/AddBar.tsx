/** « Ajouter à ce projet… » (V0.53) : un champ, une destination devinée qu'on peut changer avant d'envoyer. */
import { useState, type RefObject } from 'react'
import type { List } from '../../db/types'
import { addToProject, guessDest, type AddDest } from '../../domain/projectAdd'
import { useToast } from '../../ui/Toast'
import { IconArrowUp, IconMic } from '../../ui/icons'

const same = (a: AddDest, b: AddDest) => a.to === b.to && (a.to !== 'list' || a.listId === (b as { listId: string }).listId)

export function AddBar({ projectId, name, lists, field, onMic }: { projectId: string; name: string; lists: List[]; field: RefObject<HTMLTextAreaElement | null>; onMic: () => void }) {
  const toast = useToast()
  const [text, setText] = useState('')
  const [forced, setForced] = useState<AddDest | null>(null)
  const [busy, setBusy] = useState(false)
  const dest = forced ?? guessDest(text, lists)
  const choices: Array<[AddDest, string]> = [[{ to: 'task' }, 'Tâche'], [{ to: 'note' }, 'Note'], ...lists.map((l): [AddDest, string] => [{ to: 'list', listId: l.id }, l.name])]
  const send = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    try {
      const r = await addToProject(projectId, text, dest)
      setText(''); setForced(null)
      toast.show(r.message, { undo: r.undo })
    } catch (e) { toast.show(e instanceof Error ? e.message : 'Ajout impossible') } finally { setBusy(false) }
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); void send() }}>
      <div className="card flex items-end !rounded-[28px] py-1.5 pr-1.5 pl-4">
        <textarea ref={field} rows={1} className="max-h-40 min-w-0 flex-1 resize-none self-center bg-transparent py-2.5 outline-none [field-sizing:content]" aria-label={`Ajouter à ${name}`} placeholder={`Ajouter à ${name}…`} value={text} onChange={(e) => setText(e.target.value)} enterKeyHint="send" onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }} />
        <button type={text.trim() ? 'submit' : 'button'} disabled={busy} onClick={text.trim() ? undefined : onMic} aria-label={text.trim() ? 'Ajouter' : `Dicter à Jarvis pour ${name}`} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full active:opacity-70" style={{ background: 'var(--pj)', color: 'var(--pj-ink)' }}>{text.trim() ? <IconArrowUp /> : <IconMic />}</button>
      </div>
      {text.trim() && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="Où le ranger">
          {choices.map(([c, label]) => <button key={c.to === 'list' ? c.listId : c.to} type="button" aria-pressed={same(c, dest)} onClick={() => setForced(c)} className="min-h-[36px] rounded-full px-3 text-[14px] font-medium" style={same(c, dest) ? { background: 'var(--pj)', color: 'var(--pj-ink)' } : { background: 'var(--c-bg-3)' }}>{label}</button>)}
        </div>
      )}
    </form>
  )
}
