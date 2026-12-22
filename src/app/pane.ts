/** V0.53 : côté ouvert de l'onglet « Projets » (projets ou listes), gardé tant que l'app est ouverte. */
export type Pane = 'projects' | 'lists'
let pane: Pane = 'projects'
export const getPane = (): Pane => pane
export const setPane = (p: Pane): void => { pane = p }
