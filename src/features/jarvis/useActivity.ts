import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { CalDraft } from '../../domain/calendar'
import { buildActivity, type Activity } from '../../domain/jarvis/activity'
import { reviewFrom } from '../../domain/jarvis/hygiene'
import { getJournal } from '../../domain/jarvis/journal'

/** Ce que Jarvis fait, a fait, et attend de toi ; à jour en direct. */
export function useActivity(now: Date): Activity | undefined {
  return useLiveQuery(async () => {
    const [journal, inbox, meta] = await Promise.all([
      getJournal(),
      db.inbox.where('status').equals('new').reverse().sortBy('createdAt'),
      db.meta.bulkGet(['calOut', 'jarvisQueue', 'hygieneReview']),
    ])
    return buildActivity({
      journal, inbox, now,
      drafts: (meta[0]?.value as CalDraft[] | undefined) ?? [],
      queued: (meta[1]?.value as Array<{ said: string }> | undefined) ?? [],
      hygiene: reviewFrom(meta[2]?.value as string | undefined, journal) !== null,
    })
  }, [now.getTime()])
}
