import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { InboxItem } from '../../db/types'
import type { JarvisResult } from '../../domain/jarvis/run'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { mailHead } from '../../domain/mail'
import { TAG_LABEL, tagNames, type Tag } from '../../domain/jarvis/tags'
import { Button } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'

const TAGS: Tag['target'][] = ['task', 'event', 'note', 'list', 'resolution']
/** Le tag choisi dit quoi écrire. */
const ASK: Record<Tag['target'], string> = { task: 'Quoi faire, et pour quand ?', event: 'Quel jour, à quelle heure ?', note: 'Quoi garder ?', list: 'Quoi mettre dans la liste ?', resolution: 'Un commentaire ?' }

/**
 * V0.77 : répondre à Jarvis sur une proposition. Elle est corrigée sur place, et le contenu d'origine reste.
 * V0.95 : aussi quand il n'a rien proposé, avec des tags pour guider. Des tags sans phrase rangent tel quel, sans IA.
 */
export function FicheReply({ item, onDone, reading = false }: { item: InboxItem; /** Jarvis lit encore l'élément : ta phrase attend qu'il ait fini. */ reading?: boolean; /** Ta réponse a rangé ou jeté l'élément. */ onDone: (r: JarvisResult) => void }) {
  const toast = useToast()
  const [text, setText] = useState('')
  /** V0.94 : ta réponse en cours de lecture, montrée tout de suite ; et ce qui n'a pas marché, qui reste sur la fiche. */
  const [sent, setSent] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const busy = sent !== null
  const [tags, setTags] = useState<Tag[]>([])
  const [picking, setPicking] = useState<'list' | 'resolution' | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  // Le champ grandit avec la réponse : elle se relit en entier avant l'envoi
  useLayoutEffect(() => { const el = field.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight + 2, 160)}px` } }, [text])
  const thread = item.aiPlan?.thread ?? []
  // Une réponse arrive : elle vient au milieu de l'écran, au-dessus du message « Annuler »
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => { if (sent !== null) list.current?.lastElementChild?.scrollIntoView({ block: 'center' }) }, [sent])
  const seen = useRef(thread.length)
  useEffect(() => {
    if (thread.length > seen.current) list.current?.lastElementChild?.scrollIntoView({ block: 'center' })
    seen.current = thread.length
  }, [thread.length])
  const has = (t: Tag) => tags.some((x) => x.target === t.target && x.refId === t.refId)
  const toggle = (t: Tag) => setTags((all) => (has(t) ? all.filter((x) => x.target !== t.target || x.refId !== t.refId) : [...all, t]))
  const tap = (target: Tag['target']) => {
    if (target === 'list' || target === 'resolution') setPicking((p) => (p === target ? null : target))
    else toggle({ target })
  }
  const drop = async () => {
    const { dismissInbox } = await import('../../domain/actions')
    onDone({ ok: true, message: 'Jeté', undo: await dismissInbox(item.id) })
  }
  const send = async () => {
    const said = text.trim()
    if ((!said && !tags.length) || busy || (said && reading)) return
    setPicking(null)
    // L'agenda et un autre endroit à la fois : c'est à Jarvis de faire la part des choses
    if (!said && (tags.length === 1 || !tags.some((t) => t.target === 'event'))) {
      setProblem(null)
      setSent(tagNames(tags))
      try {
        const r = await (await import('../../domain/jarvis/tags')).fileByTags(item, tags)
        if (r.ok) onDone(r)
        else setProblem(r.message)
      } catch { setProblem('Le rangement n’a pas marché. Réessaie.') } finally { setSent(null) }
      return
    }
    setSent([tagNames(tags), said].filter(Boolean).join(' : '))
    setText('')
    setProblem(null)
    // Le clavier se ferme : la fiche, et la réponse de Jarvis, se voient
    field.current?.blur()
    const failed = (why: string) => { setText(said); setProblem(why) }
    try {
      const { replyToInbox } = await import('../../domain/jarvis/reply')
      const r = await replyToInbox(item.id, said, fetch, tags)
      if (!r.ok) return failed(r.message)
      setTags([])
      if ((await db.inbox.get(item.id))?.status !== 'new') onDone(r)
      // La réponse se lit sur la fiche ; le message ne sert qu'à annuler
      else toast.show('Proposition mise à jour', { undo: r.undo, tone: 'ok' })
    } catch {
      failed('Jarvis n’a pas pu lire ta réponse. Réessaie, ou ferme puis rouvre l’app.')
    } finally { setSent(null) }
  }
  const last = tags.at(-1)
  const hint = reading ? 'Jarvis lit encore…' : last ? ASK[last.target] : item.aiPlan?.commands.length ? 'Répondre : plutôt samedi soir…' : mailHead(item.text ?? '') ? 'Ex. : rappelle-moi d’y répondre jeudi' : 'Dis à Jarvis quoi en faire…'
  return (
    <div className="mt-3">
      {(thread.length > 0 || busy) && (
        <ul ref={list} aria-label="Tes réponses" aria-live="polite" className="mb-2 space-y-2 text-[14.5px] leading-snug">
          {thread.map((t, i) => (
            <li key={i}>
              <p className="ml-10 w-fit max-w-full justify-self-end rounded-2xl bg-bg-3 px-3.5 py-2 [overflow-wrap:anywhere]">{t.said}</p>
              <p className="mt-1.5 whitespace-pre-line [overflow-wrap:anywhere]">{t.answer}</p>
            </li>
          ))}
          {busy && (
            <li>
              <p className="ml-10 w-fit max-w-full justify-self-end rounded-2xl bg-bg-3 px-3.5 py-2 [overflow-wrap:anywhere]">{sent}</p>
              <p className="mt-1.5 animate-pulse text-ink-3">{text || sent !== tagNames(tags) ? 'Jarvis lit ta réponse…' : 'Rangement…'}</p>
            </li>
          )}
        </ul>
      )}
      {problem && <p role="alert" className="mb-2 rounded-xl bg-[color:var(--c-lv2)]/15 px-3 py-2 text-[14px] leading-snug text-ink-1">{problem}</p>}
      <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void send() }}>
        <textarea ref={field} rows={item.aiPlan ? 1 : 2} className="field min-w-0 flex-1 resize-none text-[16px]" aria-label="Répondre à Jarvis" placeholder={hint} enterKeyHint="send" maxLength={1000} value={text} disabled={busy}
          onChange={(e) => setText(e.target.value.replace(/\n/g, ' '))} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }} />
        <button type="submit" className="tap shrink-0 px-1 text-[15px] font-semibold text-accent disabled:opacity-40" disabled={busy || reading || !text.trim()}>Envoyer</button>
      </form>
      <div role="group" aria-label="Où ranger" className="mt-2 flex flex-wrap items-center gap-1 text-[13px]">
        {TAGS.map((target) => {
          const n = tags.filter((t) => t.target === target).length
          return (
            <button key={target} type="button" disabled={busy} aria-pressed={n > 0} aria-expanded={target === 'list' || target === 'resolution' ? picking === target : undefined} onClick={() => tap(target)}
              className={`min-h-[36px] rounded-full px-2.5 active:opacity-70 ${n ? 'bg-accent/12 font-semibold text-accent' : 'bg-bg-3 text-ink-2'}`}>{n ? '✓ ' : ''}{TAG_LABEL[target]}{n > 1 ? ` ×${n}` : ''}</button>
          )
        })}
        <button type="button" disabled={busy} className="min-h-[36px] px-2 text-ink-3 active:opacity-70" onClick={() => void drop()}>Jeter</button>
      </div>
      {picking && <Places kind={picking} has={has} onPick={toggle} />}
      {tags.length > 0 && !text.trim() && !busy && (
        <Button variant={item.aiPlan?.commands.length ? 'tinted' : 'primary'} className="mt-2 w-full" onClick={() => void send()}>Ranger : {tagNames(tags)}</Button>
      )}
    </div>
  )
}

/** Quelle liste, ou quel suivi : ouvert sous les tags, sans quitter la phrase en cours. */
function Places({ kind, has, onPick }: { kind: 'list' | 'resolution'; has: (t: Tag) => boolean; onPick: (t: Tag) => void }) {
  const all = useLiveQuery(async () => (kind === 'list'
    ? await db.lists.orderBy('order').filter((l) => !l.deletedAt).toArray()
    : await db.resolutions.orderBy('order').filter((r) => !r.deletedAt && !r.autoTrack).toArray()).map((x) => ({ id: x.id, name: x.name })), [kind], [])
  return (
    <div role="group" aria-label={kind === 'list' ? 'Vers quelle liste ?' : 'Quel suivi ?'} className="mt-2 flex max-h-[190px] flex-wrap gap-1.5 overflow-y-auto rounded-xl bg-bg-2 p-2 text-[13px]">
      {all.map((x) => {
        const t: Tag = { target: kind, refId: x.id, name: x.name }
        return <button key={x.id} type="button" aria-pressed={has(t)} onClick={() => onPick(t)} className={`min-h-[36px] rounded-full px-3 active:opacity-70 ${has(t) ? 'bg-accent/12 font-semibold text-accent' : 'bg-bg-3 text-ink-1'}`}>{has(t) ? '✓ ' : ''}{x.name}</button>
      })}
    </div>
  )
}
