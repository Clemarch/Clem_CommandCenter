import type { CockpitDB } from './schema'
import { nowIso, uid } from '../lib/ids'
import type { List, Resolution } from './types'

export const BUILTIN_LISTS: Array<Pick<List, 'name' | 'slug'>> = [
  { name: 'Courses', slug: 'courses' },
  { name: 'Cadeaux', slug: 'cadeaux' },
  { name: 'Inoushka', slug: 'inoushka' },
]

export const BUILTIN_RESOLUTIONS: Array<Pick<Resolution, 'name' | 'slug' | 'description' | 'autoTrack'>> = [
  { name: 'Le Fil du Cockpit', slug: 'fil-du-cockpit', description: "Jours d'utilisation de l'app", autoTrack: 'appUsage' },
  { name: 'Sport', slug: 'sport', description: 'Course, escalade…' },
  { name: 'Culture', slug: 'culture', description: 'Cinéma, théâtre, musées…' },
  { name: 'Liens & Proches', slug: 'liens-proches', description: 'Contacter ou voir les personnes que je ne vois pas assez' },
  { name: 'Lecture', slug: 'lecture', description: 'Livres, articles longs…' },
]

/** Idempotent : ne crée que ce qui manque (par slug). */
export async function seed(db: CockpitDB): Promise<void> {
  await db.transaction('rw', db.lists, db.resolutions, async () => {
    const now = nowIso()
    for (const [i, l] of BUILTIN_LISTS.entries()) {
      if (!(await db.lists.where('slug').equals(l.slug).first())) {
        await db.lists.add({ ...l, id: uid(), order: i, builtIn: true, mirrorToReminders: true, createdAt: now, updatedAt: now })
      }
    }
    for (const [i, r] of BUILTIN_RESOLUTIONS.entries()) {
      if (!(await db.resolutions.where('slug').equals(r.slug).first())) {
        await db.resolutions.add({ ...r, id: uid(), order: i, createdAt: now, updatedAt: now })
      }
    }
  })
}
