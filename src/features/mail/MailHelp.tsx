/** V0.32 : « Quel bouton choisir ? » : chaque geste du centre e-mails en une ligne, pour décider sans hésiter. */
import { Sheet } from '../../ui/Sheet'

export const MAIL_BUTTONS: Array<[string, string]> = [
  ['Jarvis', 'Il y a quelque chose à faire (rendez-vous, billet, facture, réponse) : Jarvis crée l’événement ou la tâche, joint le billet, et le message passe dans À faire.'],
  ['Tâche…', 'Tu dois faire quelque chose mais pas tout de suite (payer, répondre, envoyer un document). Ajoute une consigne si tu veux (« payer avant le 20, projet Admin ») : Jarvis crée la tâche avec la date limite qu’il trouve.'],
  ['Reporter…', 'Pas maintenant, mais tu veux le revoir (ce soir, demain, lundi) : il quitte la liste et revient tout seul à cette date.'],
  ['Attendre…', 'Tu as écrit (ou on doit te répondre) et tu attends : l’e-mail sort de la liste. Si l’expéditeur répond, l’attente se clôt toute seule ; sinon il revient à la date choisie pour que tu relances.'],
  ['Archiver', 'Lu, utile à garder (confirmation, échange, facture déjà payée). Il quitte la boîte de réception et reste retrouvable.'],
  ['À lire', 'Pas important pour l’instant (newsletter que tu lis parfois). Jarvis s’en souvient pour les messages semblables.'],
  ['Corbeille', 'Légitime mais sans valeur une fois lu (code de connexion, « votre colis est livré », promo d’une marque que tu aimes bien). Effacé par ta boîte au bout de 30 jours environ, sans pénaliser l’expéditeur.'],
  ['Spam', 'Tu ne l’as jamais demandé, ou c’est suspect (hameçonnage). Il part dans le dossier Indésirables et le filtre de ta boîte apprend : les suivants n’arriveront plus en réception.'],
  ['Se désabonner', 'Une newsletter que tu as acceptée un jour mais ne lis plus. C’est la bonne réponse plutôt que Spam : l’expéditeur arrête d’écrire. Sans IA : en un geste si l’expéditeur l’accepte, sinon sa page s’ouvre.'],
  ['Expéditeur', 'Touche le nom (ou « Expéditeur ») pour voir ses derniers e-mails et décider pour tous d’un coup : Archiver, Corbeille, Spam ou Se désabonner.'],
  ['Masquer', 'Règle pour un expéditeur que tu ne veux plus voir dans le Cockpit mais garder dans ta boîte (relevés automatiques, alertes que tu lis ailleurs). Rien n’est signalé à l’expéditeur.'],
]

export function MailHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Quel bouton choisir ?">
      <div className="space-y-2.5 pb-3">
        <p className="px-1 text-[13.5px] text-ink-2">Règle d’or : chaque message est décidé une fois. À traiter doit se vider deux fois par jour, À lire quand tu as le temps. Touche une ligne : toutes les actions apparaissent, sans ouvrir le message. Balaye vers la gauche pour archiver.</p>
        {MAIL_BUTTONS.map(([k, v]) => (
          <div key={k} className="rounded-xl bg-bg-2 p-3">
            <div className="text-[14.5px] font-semibold">{k}</div>
            <div className="mt-0.5 text-[13.5px] text-ink-2">{v}</div>
          </div>
        ))}
        <p className="px-1 text-[12.5px] text-ink-3">Masquer ou Spam ? Spam pour ce qui n’aurait jamais dû arriver. Masquer pour un expéditeur légitime que tu ne veux juste pas voir ici. Une newsletter : se désabonner.</p>
      </div>
    </Sheet>
  )
}
