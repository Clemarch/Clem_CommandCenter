/** Ce qui parle d'un autre pays que le projet (V0.54) : à part et expliqué, avec un geste pour le ranger au bon endroit. */
import { dueLine, isOpen, type Elsewhere, type PageData } from '../../domain/projectPage'
import { keepHere, moveAbroad } from '../../domain/projectMove'
import { IconList, IconNote } from '../../ui/icons'
import { useToast } from '../../ui/Toast'
import { Block, Btn, Card, Row, TaskRow, type PageActions } from './parts'

export function ElsewhereBlocks({ d, now, act, has }: { d: PageData; now: Date; act: PageActions; /** Pays qui ont déjà leur projet. */ has: string[] }) {
  return <>{(d.elsewhere ?? []).map((x) => <One key={x.country} x={x} d={d} now={now} act={act} exists={has.includes(x.country)} />)}</>
}

function One({ x, d, now, act, exists }: { x: Elsewhere; d: PageData; now: Date; act: PageActions; exists: boolean }) {
  const toast = useToast()
  const tasks = x.tasks.filter(isOpen).sort((a, b) => (a.hardDeadline ?? a.dueAt ?? '9').localeCompare(b.hardDeadline ?? b.dueAt ?? '9'))
  if (!tasks.length && !x.notes.length && !x.lists.length) return null
  const move = async () => { const r = await moveAbroad(x); toast.show(r.message, { undo: r.undo }) }
  const keep = async () => { toast.show(`${x.country} reste dans ${d.project.name}`, { undo: await keepHere(d.project.id, x.country) }) }
  return (
    <Block title={`À part : ${x.country}`}>
      <Card className="pt-1 pb-4">
        <p className="pj-sub border-b border-line py-2.5 text-[14px] leading-snug">Rangé dans ce projet, mais ça parle d’un autre pays{d.trip ? ', souvent la suite de ton itinéraire' : ''}.</p>
        {tasks.map((t) => <TaskRow key={t.id} t={t} sub={dueLine(t, now)} act={act} />)}
        {x.notes.map((n) => <Row key={n.id} icon={<IconNote width={20} height={20} />} title={n.title || 'Note sans titre'} onClick={() => act.push({ kind: 'note', id: n.id })} />)}
        {x.lists.map((l) => <Row key={l.id} icon={<IconList width={20} height={20} />} title={l.name} onClick={() => act.push({ kind: 'list', id: l.id })} />)}
        <div className="flex gap-2 pt-3"><Btn onClick={() => void move()}>{exists ? `Ranger dans ${x.country}` : 'Créer le projet'}</Btn><Btn kind="soft" onClick={() => void keep()}>Garder ici</Btn></div>
      </Card>
    </Block>
  )
}
