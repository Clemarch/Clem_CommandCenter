import type { Project } from '../../db/types'

export const STATUS_LABEL: Record<Project['status'], string> = { idea: 'Idée', active: 'En cours', paused: 'En pause', done: 'Terminé' }
