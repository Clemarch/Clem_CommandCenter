import { Fragment, lazy, Suspense, type ComponentProps } from 'react'
import type EditableRowsType from './EditableLine'

const EditableRows = lazy(() => import('./EditableLine'))

/** V0.75 : les lignes d'une proposition, lisibles tout de suite, corrigeables dès que l'éditeur est chargé (hors du démarrage). */
export function ProposalLines(p: ComponentProps<typeof EditableRowsType>) {
  return <Suspense fallback={<>{p.lines.map((l, i) => <Fragment key={i}>{p.row(i, l, false)}</Fragment>)}</>}><EditableRows {...p} /></Suspense>
}
