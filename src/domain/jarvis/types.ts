export type { Level } from '../../db/types'
/** '+1h' | 'tomorrow' | 'later' ou une date ISO précise. */
export type SnoozeKindOrDate = '+1h' | 'tomorrow' | 'later' | string
