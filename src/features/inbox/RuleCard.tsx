import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { answerRule, LOG, NO, ruleToAsk, saveChoiceRule } from '../../domain/jarvis/choices'
import { Button } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'

/** V0.77 : trois rangements identiques de suite : Jarvis propose d'en faire une règle, dont tu peux changer les mots. */
export function RuleCard() {
  const toast = useToast()
  const ask = useLiveQuery(async () => ruleToAsk(((await db.meta.get(LOG))?.value as never[] | undefined) ?? [], ((await db.meta.get(NO))?.value as string[] | undefined) ?? []), [], null)
  const [text, setText] = useState<{ key: string; value: string } | null>(null)
  if (!ask) return null
  const value = text?.key === ask.key ? text.value : ask.text
  const yes = async () => {
    await answerRule(ask, false)
    await saveChoiceRule(value)
    toast.show('Règle retenue. Elle se corrige dans Réglages › Ce que Jarvis sait')
  }
  return (
    <section aria-label="Règle proposée" className="card p-4">
      <p className="text-[16px] leading-snug font-semibold">Trois fois de suite, tu as fait le même choix. J’en fais une règle ?</p>
      <textarea className="field mt-2 text-[15px]" rows={2} aria-label="Texte de la règle" value={value} onChange={(e) => setText({ key: ask.key, value: e.target.value })} />
      <div className="mt-2 flex gap-2">
        <Button className="flex-1" onClick={() => void answerRule(ask, false)}>Non</Button>
        <Button variant="primary" className="flex-[2]" disabled={!value.trim()} onClick={() => void yes()}>Oui, retenir</Button>
      </div>
    </section>
  )
}
