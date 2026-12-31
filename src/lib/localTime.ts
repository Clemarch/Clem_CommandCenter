/**
 * L'heure là où tu étais (V1.04).
 *
 * Un instant se garde en heure universelle. Un +1 noté à 0 h 30 le 1er janvier à Helsinki redevenait donc un +1 du
 * 31 décembre au retour, plus à l'ouest, et changeait d'année. Chaque fait garde maintenant le décalage de l'iPhone au moment où
 * il est noté (`off`, en minutes) : il se relit partout avec le jour et l'heure de l'endroit où il a eu lieu.
 */

/** Décalage de l'iPhone à cette date, en minutes : 60 à Paris l'hiver, 120 à Helsinki. */
export const offsetOf = (d: Date = new Date()): number => 0 - d.getTimezoneOffset()

/** La date et l'heure lues sur place, posées sur l'horloge d'ici. Sans décalage connu, l'instant tel quel. */
export function wallClock(at: string, off?: number): Date {
  const d = new Date(at)
  if (off === undefined || off === offsetOf(d)) return d
  const u = new Date(d.getTime() + off * 60_000)
  return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate(), u.getUTCHours(), u.getUTCMinutes(), u.getUTCSeconds(), u.getUTCMilliseconds())
}

/**
 * Des faits prêts à compter par jour, semaine, mois ou année. Un fait noté ce matin plus à l'est peut tomber « plus tard »
 * sur l'horloge d'ici : il est alors ramené à maintenant, pour compter tout de suite.
 */
export function here<T extends { at: string; off?: number }>(rows: T[], now: Date = new Date()): T[] {
  return rows.map((r) => {
    const d = wallClock(r.at, r.off)
    if (d.getTime() === Date.parse(r.at)) return r
    return { ...r, at: (d > now && new Date(r.at) <= now ? now : d).toISOString() }
  })
}
