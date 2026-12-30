import { addDays, addHours, setHours, setMinutes, setSeconds, setMilliseconds, startOfDay, endOfDay } from 'date-fns'

export const DAY_START_HOUR = 9

/** Ce jour-là, à l'heure donnée (heure locale). */
export function atHour(d: Date, hour = DAY_START_HOUR, minute = 0): Date {
  return setMilliseconds(setSeconds(setMinutes(setHours(d, hour), minute), 0), 0)
}

export { addDays, addHours, startOfDay, endOfDay }
