/** Réglages › Jarvis › Liens Instagram (V0.99) : ce qui sera relu et à quel prix, l'avancement, puis chaque changement avec son avant. */
import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Button, Fold } from '../../ui/primitives'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { pauseReread, rereadChanges, rereadPlan, rereadState, retryUnread, startReread, undoChange, undoReread, type Change } from '../../domain/reread'
import { Card } from './SettingsUi'

const usd = (n: number) => (n < 0.01 ? 'moins de 0,01 $' : `${n.toFixed(2).replace('.', ',')} $`)
const s = (n: number) => (n > 1 ? 's' : '')
const NAMES: Record<string, string> = { text: 'Nom', summary: 'Résumé', notes: 'Description', kind: 'Type', title: 'Titre', body: 'Texte', url: 'Lien' }
const show = (v: unknown): string => (v === undefined || v === '' ? '(vide)' : typeof v === 'string' ? v : Object.values(v as object).filter(Boolean).join(' · ') || '(vide)')

export function RereadPage() {
  const toast = useToast()
  const state = useLiveQuery(() => rereadState(), [])
  const plan = useLiveQuery(() => rereadPlan(), [])
  const changes = useLiveQuery(() => rereadChanges(), [], [] as Change[])
  if (!state || !plan) return null
  const left = plan.items + plan.texts + plan.titles
  const live = changes.filter((c) => !c.undoneAt)
  const go = (f: () => Promise<void>) => () => void f().catch((e) => toast.show(e instanceof Error ? e.message : 'Relecture impossible'))
  const undoAll = async () => {
    if (!window.confirm(`Annuler les ${live.length} changements ?`)) return
    const r = await undoReread()
    toast.show(`${r.undone} changement${s(r.undone)} annulé${s(r.undone)}${r.kept ? ` · ${r.kept} modifié${s(r.kept)} depuis, gardé${s(r.kept)}` : ''}`)
  }
  return (
    <>
      <Card>
        {state.on ? (
          <div role="status">
            <p className="num text-[15px] font-semibold">Relecture : {state.done} sur {state.total}</p>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-bg-3"><div className="h-full bg-accent" style={{ width: `${state.total ? (100 * state.done) / state.total : 0}%` }} /></div>
            <p className="mt-2 text-[13px] text-ink-3">{state.stopped ?? 'Tu peux continuer à utiliser l’app. Si tu la fermes, la suite reprend à l’ouverture.'}</p>
          </div>
        ) : left ? (
          <div>
            <p className="text-[15px] font-semibold">À relire</p>
            <ul className="num mt-1 space-y-0.5 text-[14.5px] text-ink-2">
              {plan.items > 0 && <li>{plan.items} lien{s(plan.items)} dans tes listes</li>}
              {plan.texts > 0 && <li>{plan.texts} passage{s(plan.texts)} de tes notes et carnets</li>}
              {plan.titles > 0 && <li>{plan.titles} titre{s(plan.titles)} de note à raccourcir</li>}
            </ul>
            <p className="num mt-2 text-[14.5px]">Coût estimé : {usd(plan.low)}{plan.high > plan.low + 0.005 ? `, et ${usd(plan.high)} au plus si Instagram bloque la lecture` : ''}.</p>
            <p className="mt-1 text-[13px] text-ink-3">Ce que tu as écrit reste. Chaque changement s’annule, même plus tard.</p>
            {state.stopped && <p className="mt-1 text-[13px] text-imp">{state.stopped}</p>}
          </div>
        ) : <p className="text-[15px]">Tout est relu.</p>}
        {state.on ? <Button className="w-full" onClick={go(pauseReread)}>Mettre en pause</Button>
          : left > 0 && <Button variant="primary" className="w-full" onClick={go(() => startReread())}>{state.stopped ? 'Reprendre' : 'Relire et raccourcir'}</Button>}
      </Card>
      {state.unread.length > 0 && !state.on && (
        <Fold title={`${state.unread.length} illisible${s(state.unread.length)}`} hint="Publication privée, supprimée, ou Instagram fermé">
          <ul className="space-y-2">{state.unread.map((u) => <li key={u.url} className="text-[14.5px]"><a className="wrap-anywhere text-accent" href={u.url} target="_blank" rel="noreferrer">{u.label} ↗</a></li>)}</ul>
          <Button className="mt-3 w-full" onClick={go(retryUnread)}>Réessayer</Button>
        </Fold>
      )}
      {changes.length > 0 && (
        <section aria-label="Changements">
          <div className="flex items-center justify-between px-1 pb-1.5">
            <span className="num text-[13px] text-ink-3">{live.length} changement{s(live.length)}</span>
            {live.length > 0 && !state.on && <button className="min-h-[36px] text-[14px] font-semibold text-accent" onClick={() => void undoAll()}>Tout annuler</button>}
          </div>
          <div className="card divide-y divide-line">{[...changes].reverse().map((c) => <Row key={c.id} c={c} />)}</div>
        </section>
      )}
    </>
  )
}

function Row({ c }: { c: Change }) {
  const { push } = useNav()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const renamed = c.from !== c.to
  const undo = async () => toast.show((await undoChange(c)) ? 'Annulé' : 'Modifié depuis : gardé tel quel')
  const before: Array<[string, string]> = c.what === 'item' ? Object.entries(c.before).map(([k, v]) => [NAMES[k] ?? 'Infos', show(v)]) : [['Texte', show(c.before.body ?? c.before.block)]]
  return (
    <article className={`px-4 py-3 ${c.undoneAt ? 'opacity-50' : ''}`}>
      <p className="wrap-anywhere text-[15.5px] font-semibold">{c.undoneAt ? c.from : c.to}</p>
      {renamed && !c.undoneAt && <p className="line-clamp-2 wrap-anywhere text-[13px] text-ink-3">Avant : {c.from}</p>}
      <div className="mt-1 flex gap-4 text-[14px] font-semibold text-accent">
        <button className="min-h-[36px]" onClick={() => push(c.what === 'item' ? { kind: 'list', id: c.listId! } : { kind: 'note', id: c.ref })}>Ouvrir</button>
        <button className="min-h-[36px]" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Masquer l’avant' : 'Voir l’avant'}</button>
        {c.undoneAt ? <span className="self-center font-normal text-ink-3">Annulé</span> : <button className="min-h-[36px]" onClick={() => void undo()}>Annuler</button>}
      </div>
      {open && <dl className="mt-1 space-y-1.5 rounded-xl bg-bg-3 p-3 text-[13px]">{before.map(([k, v]) => <div key={k}><dt className="text-ink-3">{k}</dt><dd className="wrap-anywhere whitespace-pre-wrap">{v}</dd></div>)}</dl>}
    </article>
  )
}
