import type { ListTheme } from '../db/types'

/** V0.53 : côté ouvert de l'onglet « Projets » (projets ou listes), gardé tant que l'app est ouverte. */
export type Pane = 'projects' | 'lists'
let pane: Pane = 'projects'
export const getPane = (): Pane => pane
export const setPane = (p: Pane): void => { pane = p }

/** V1.00 : recherche et thème en cours dans les listes, retrouvés au retour d'une liste. */
export interface Browsing { q: string; theme?: ListTheme }
let browsing: Browsing = { q: '' }
export const getBrowsing = (): Browsing => browsing
export const setBrowsing = (b: Browsing): void => { browsing = b }
