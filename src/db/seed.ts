import type { CockpitDB } from './schema'
import { nowIso, uid } from '../lib/ids'
import type { List, Resolution } from './types'

export const BUILTIN_LISTS: Array<Pick<List, 'name' | 'slug'>> = [
  { name: 'Courses', slug: 'courses' },
  { name: 'Cadeaux Inoushka', slug: 'cadeaux-inoushka' },
]

export const BUILTIN_RESOLUTIONS: Array<Pick<Resolution, 'name' | 'slug' | 'description' | 'autoTrack' | 'streak'>> = [
  { name: 'Le Fil du Cockpit', slug: 'fil-du-cockpit', description: "Jours d'utilisation de l'app", autoTrack: 'appUsage', streak: { every: 1, unit: 'day' } },
  { name: 'Sport', slug: 'sport', description: 'Course, escalade…' },
  { name: 'Culture', slug: 'culture', description: 'Cinéma, théâtre, musées…' },
  { name: 'Liens & Proches', slug: 'liens-proches', description: 'Contacter ou voir les personnes que je ne vois pas assez' },
  { name: 'Lecture', slug: 'lecture', description: 'Livres, articles longs…' },
]

/**
 * Migration v0.1.0 → v0.1.1 : les listes « Cadeaux » et « Inoushka » n'en font qu'une,
 * « Cadeaux Inoushka ». On renomme « Cadeaux », on y déplace les éléments d'« Inoushka »,
 * puis on retire « Inoushka » (suppression douce). Idempotent.
 */
async function mergeGiftLists(db: CockpitDB, now: string): Promise<void> {
  const target = await db.lists.where('slug').equals('cadeaux-inoushka').first()
  const cadeaux = await db.lists.where('slug').equals('cadeaux').first()
  const inoushka = await db.lists.where('slug').equals('inoushka').first()
  let targetId = target?.id
  if (!targetId && cadeaux?.builtIn) {
    await db.lists.update(cadeaux.id, { name: 'Cadeaux Inoushka', slug: 'cadeaux-inoushka', updatedAt: now })
    targetId = cadeaux.id
  }
  if (!targetId && inoushka?.builtIn) {
    await db.lists.update(inoushka.id, { name: 'Cadeaux Inoushka', slug: 'cadeaux-inoushka', updatedAt: now })
    return
  }
  if (targetId && inoushka?.builtIn && inoushka.id !== targetId) {
    await db.listItems.where('listId').equals(inoushka.id).modify({ listId: targetId, updatedAt: now })
    await db.lists.update(inoushka.id, { slug: `inoushka-fusionnee-${inoushka.id.slice(0, 8)}`, deletedAt: now, updatedAt: now })
  }
}

/** Idempotent : ne crée que ce qui manque (par slug). */
export async function seed(db: CockpitDB): Promise<void> {
  await db.transaction('rw', db.lists, db.listItems, db.resolutions, db.meta, async () => {
    const now = nowIso()
    await mergeGiftLists(db, now)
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
    // v0.2.1 : la série 🔥 quotidienne est activée une fois pour « Le Fil du Cockpit » (modifiable ensuite).
    if (!(await db.meta.get('streakDefaults'))) {
      const fil = await db.resolutions.where('slug').equals('fil-du-cockpit').first()
      if (fil && !fil.streak) await db.resolutions.update(fil.id, { streak: { every: 1, unit: 'day' } })
      await db.meta.put({ key: 'streakDefaults', value: true })
    }
  })
}
