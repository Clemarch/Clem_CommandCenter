import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { InboxItem, TriageTarget } from '../../db/types'
import { Header, Button, Empty } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { AttachmentView } from '../../ui/Attachment'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { dismissInbox, triageInbox } from '../../domain/actions'
import { importFromReminders } from '../../bridge/bridgeService'
import { applyInboxPlan } from '../../domain/jarvis/run'
import type { Screen } from '../../app/nav'
import { ago } from '../../lib/format'
import { domainOf } from '../../lib/text'

const LABEL: Record<TriageTarget, string> = { task: 'Tâche créée', list: 'Ajouté à la liste', note: 'Note créée', resolution: 'Suivi +1' }

export function InboxView() {
  const { pop, push } = useNav()
  const toast = useToast()
  const items = useLiveQuery(() => db.inbox.where('status').equals('new').reverse().sortBy('createdAt'), [], [] as InboxItem[])
  const lists = useLiveQuery(() => db.lists.orderBy('order').filter((l) => !l.deletedAt).toArray(), [], [])
  const resolutions = useLiveQuery(() => db.resolutions.orderBy('order').filter((r) => !r.autoTrack).toArray(), [], [])
  const [picker, setPicker] = useState<{ item: InboxItem; kind: 'list' | 'resolution' } | null>(null)

  const triage = async (item: InboxItem, target: TriageTarget, refId?: string) => {
    setPicker(null)
    const r = await triageInbox(item.id, target, refId)
    const screen: Screen | undefined = target === 'task' ? { kind: 'task', id: r.id } : target === 'note' ? { kind: 'note', id: r.id } : target === 'list' && refId ? { kind: 'list', id: refId } : undefined
    toast.show(LABEL[target], { undo: r.undo, action: screen ? { label: 'Ouvrir', run: () => push(screen) } : undefined })
  }
  const dismiss = async (item: InboxItem) => toast.show('Jeté', { undo: await dismissInbox(item.id) })

  return (
    <>
      <Header
        title="Inbox"
        kicker={`${items.length} à trier`}
        onBack={pop}
        right={<Button variant="ghost" className="text-[14px]" onClick={async () => {
          try {
            const r = await importFromReminders(await navigator.clipboard.readText())
            toast.show(`Depuis Rappels : ${r.captured} captures, ${r.added} éléments, ${r.skipped} déjà connus`)
          } catch { toast.show('Lecture du presse-papier refusée : passe par Réglages') }
        }}>Depuis Rappels</Button>}
      />
      <div className="space-y-3 px-4">
        {items.length === 0 && <Empty>Tout est trié. Rien ne traîne.</Empty>}
        {items.map((it) => (
          <article key={it.id} className="card p-4">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                {it.text && it.text !== it.url && <p className={`text-[16px] leading-snug whitespace-pre-wrap break-words ${it.kind === 'photo' || it.text.startsWith('Jarvis ') ? 'line-clamp-6' : ''}`}>{it.text.replace('\n— lu sur l’image —\n', '\n').replace(/^Jarvis [^\n]*\n---\n/, '')}</p>}
                {it.url && <a href={it.url} target="_blank" rel="noreferrer" className="mt-1 block truncate text-[14px] text-urg">{domainOf(it.url)}</a>}
                {!it.text && !it.url && <p className="text-ink-2">{it.kind === 'photo' ? 'Photo' : 'Mémo vocal'}</p>}
                {it.kind === 'audio' && it.text && <p className="mt-0.5 text-[12px] text-ink-3">Transcription du mémo</p>}
              </div>
              {it.kind === 'photo' && it.attachmentId && <AttachmentView id={it.attachmentId} compact />}
            </div>
            {it.kind === 'audio' && it.attachmentId && <div className="mt-2"><AttachmentView id={it.attachmentId} /></div>}
            <div className="mt-1 text-[12px] text-ink-3">{ago(it.createdAt)}{it.source !== 'app' && ' · via Rappels'}</div>
            {it.aiPlan?.warning && <p className="mt-3 rounded-lg bg-urg/10 px-3 py-2 text-[13px] text-urg">⚠️ {it.aiPlan.warning}</p>}
            {!!it.aiPlan?.doubts?.length && (
              <ul className="mt-2 space-y-0.5 text-[13px] text-ink-2">{it.aiPlan.doubts.map((d) => <li key={d}>– {d}</li>)}</ul>
            )}
            {it.aiPlan && (
              <Button variant="primary" className="mt-3 w-full !justify-start text-left" onClick={async () => {
                const r = await applyInboxPlan(it.id)
                toast.show(r.message, { undo: r.undo, action: r.screen ? { label: 'Ouvrir', run: () => push(r.screen!) } : undefined })
              }}>
                <span className="min-w-0"><span className="block text-[12px] font-normal opacity-80">Jarvis propose</span>{it.aiPlan.summary}</span>
              </Button>
            )}
            {!it.aiPlan && it.suggestion && (
              <Button variant="primary" className="mt-3 w-full" onClick={() => triage(it, it.suggestion!.target, it.suggestion!.refId)}>
                {it.suggestion.label}<span className="text-[12px] font-normal opacity-70">· {it.suggestion.reason}</span>
              </Button>
            )}
            <div className="mt-2 grid grid-cols-5 gap-1.5 text-[13px]">
              <Button className="!px-1" onClick={() => triage(it, 'task')}>Tâche</Button>
              <Button className="!px-1" onClick={() => setPicker({ item: it, kind: 'list' })}>Liste</Button>
              <Button className="!px-1" onClick={() => triage(it, 'note')}>Note</Button>
              <Button className="!px-1" onClick={() => setPicker({ item: it, kind: 'resolution' })}>Suivi</Button>
              <Button className="!px-1" variant="ghost" onClick={() => dismiss(it)}>Jeter</Button>
            </div>
          </article>
        ))}
      </div>
      <Sheet open={!!picker} onClose={() => setPicker(null)} title={picker?.kind === 'list' ? 'Vers quelle liste ?' : 'Quel suivi ?'}>
        <div className="grid gap-2 pb-2">
          {(picker?.kind === 'list' ? lists : resolutions).map((x) => (
            <Button key={x.id} className="justify-start" onClick={() => picker && triage(picker.item, picker.kind, x.id)}>{x.name}</Button>
          ))}
        </div>
      </Sheet>
    </>
  )
}
