import type { CockpitDB } from './schema'
import { nowIso, uid } from '../lib/ids'
import type { List, Resolution } from './types'

export const BUILTIN_LISTS: Array<Pick<List, 'name' | 'slug'>> = [
  { name: 'Courses', slug: 'courses' },
  { name: 'Idées cadeaux', slug: 'cadeaux' },
]

export const BUILTIN_RESOLUTIONS: Array<Pick<Resolution, 'name' | 'slug' | 'description' | 'autoTrack' | 'streak'>> = [
  { name: 'Le Fil du Cockpit', slug: 'fil-du-cockpit', description: "Jours d'utilisation de l'app", autoTrack: 'appUsage', streak: { every: 1, unit: 'day' } },
  { name: 'Sport', slug: 'sport', description: 'Course, natation…' },
  { name: 'Culture', slug: 'culture', description: 'Cinéma, théâtre, musées…' },
  { name: 'Liens & Proches', slug: 'liens-proches', description: 'Contacter ou voir les personnes que je ne vois pas assez' },
  { name: 'Lecture', slug: 'lecture', description: 'Livres, articles longs…' },
]

/** Idempotent : ne crée que ce qui manque (par slug). */
export async function seed(db: CockpitDB): Promise<void> {
  await db.transaction('rw', db.lists, db.listItems, db.resolutions, db.meta, async () => {
    const now = nowIso()
    for (const [i, l] of BUILTIN_LISTS.entries()) {
      // V0.75 : une liste de cadeaux au nom de quelqu'un (« Cadeaux Camille »), déjà là, en tient lieu
      if (!(await db.lists.where('slug').startsWith(l.slug).first())) {
        await db.lists.add({ ...l, id: uid(), order: i, builtIn: true, mirrorToReminders: true, createdAt: now, updatedAt: now })
      }
    }
    for (const [i, r] of BUILTIN_RESOLUTIONS.entries()) {
      if (!(await db.resolutions.where('slug').equals(r.slug).first())) {
        await db.resolutions.add({ ...r, id: uid(), order: i, createdAt: now, updatedAt: now })
      }
    }
    // v0.2.1 : la série 🔥 quotidienne est activée une fois pour « Le Fil du Cockpit » (modifiable ensuite).
    if (!(await db.meta.get('streakDefaults'))) {
      const fil = await db.resolutions.where('slug').equals('fil-du-cockpit').first()
      if (fil && !fil.streak) await db.resolutions.update(fil.id, { streak: { every: 1, unit: 'day' } })
      await db.meta.put({ key: 'streakDefaults', value: true })
    }
  })
}
