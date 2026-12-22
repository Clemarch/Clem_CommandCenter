import { describe, expect, it } from 'vitest'
import { readDoc, typeInWords } from './docRead'
import { dayProgram } from './program'
import { parseTrip } from './trip'

/** Itinéraires inventés : d'autres pays, d'autres mises en page, et un planning qui n'est pas un voyage. */
const mk = (t: string, r: string, days: string) => `${t}\n${r}\nVersion 3 du 2 janvier 2027\n\nL'ESSENTIEL\nMaintenant : réserver l'hydravion et le guide.\n\n${days}\n\nSOURCES\nBlogs divers et offices de tourisme consultés en ligne pour préparer le voyage, avec les horaires donnés à titre indicatif.\n`
const TRIPS: Record<string, string> = {
maldives: mk('MALDIVES', 'Du dimanche 31 janvier au mardi 2 février 2027', `DIMANCHE 31 JANVIER — Malé, puis Maafushi
TRANSPORT
Speedboat Malé → Maafushi, environ 45 minutes : prendre celui de 16h.
• 13h · Déjeuner à Hulhumalé.
• 17h30 · Plage des bikinis
On dort : Coral Guesthouse, Maafushi (nuit 1 sur 2)

LUNDI 1ER FÉVRIER — Raies manta et banc de sable
• 8h30 · Sortie snorkeling, retour vers 13h
• Après-midi libre : plage.
• Dîner sur la plage (19h30)
On dort : Coral Guesthouse, Maafushi (nuit 2 sur 2)

MARDI 2 FÉVRIER — Hydravion vers Baa
• 9h15 · Hydravion Malé → Baa, arrivée vers 10h
• 11h · Installation
On dort : Dharavandhoo, île locale`),
srilanka: mk('SRI LANKA', 'Du vendredi 27 au dimanche 29 août 2027', `VENDREDI 27 AOÛT — Kandy et le temple de la Dent
• 1. Le temple de la Dent (9h-11h)
• 2. Le jardin botanique (vers 14h, environ 2h)
On dort : Kandy (1 nuit)

SAMEDI 28 AOÛT — Le train bleu jusqu'à Ella
TRANSPORT
Train Kandy → Ella, 2e classe réservée, environ 7h : départ à 8h47. Arrivée vers 15h30.
• 17h · Tuk-tuk vers Little Adam's Peak
On dort : Ella (nuit 1 sur 2)

DIMANCHE 29 AOÛT — Nine Arch Bridge
• Matin : le pont aux neuf arches.
• 15h · Van privé vers Mirissa, réservé la veille
On dort : Mirissa`),
libre: `Laos avec Zoé
Programme du voyage, 6 au 8 mars 2027

Jour 1 - Samedi 6 mars : Luang Prabang
08:30 Petit-déjeuner au marché
10h00 - Temple Vat Xieng Thong
14h : cascade de Kuang Si, environ 3h
Hôtel : Villa Mekong, Luang Prabang

Jour 2 - Dimanche 7 mars : bateau vers les grottes de Pak Ou
9h - Bateau vers Pak Ou, arrivée vers 11h
Nuit : Villa Mekong, Luang Prabang

Jour 3 - Lundi 8 mars : train pour Vang Vieng
11:15 Train Luang Prabang - Vang Vieng, réservé
Nuit à Vang Vieng
`,
anglais: `Sri Lanka trip
Day 1 - 4 March 2027: Colombo
9:00 Breakfast
14:30 Train to Galle, arrival around 17:00
Hotel: Fort Inn, Galle
Day 2 - 5 March 2027: Galle fort
10:00 Fort walk
Hotel: Fort Inn, Galle
`,
jours: `Week-end Laos, du 12 au 14 mars 2027
Jour 1 : arrivée à Vientiane
18h : dîner au bord du Mékong
Hôtel : Riverside
Jour 2 : Patuxai et That Luang
9h : temple That Luang
Hôtel : Riverside
Jour 3 : vol retour
7h : taxi pour l'aéroport
`,
reunion: `Projet cuisine : planning du chantier
Lundi 4 janvier 2027 : démolition
9h : arrivée de l'artisan
Mardi 5 janvier 2027 : plomberie
Vendredi 15 janvier 2027 : livraison des meubles
`,
}
const H = (m: number) => `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`
const read = (k: string) => parseTrip(TRIPS[k])!
const prog = (k: string, date: string) => dayProgram(read(k).days.find((d) => d.date === date)!).map((p) => `${H(p.start)}-${H(p.end)} ${p.kind} ${p.title}`)
const nights = (k: string) => read(k).days.map((d) => `${d.date} ${d.title} | ${d.sleep ?? ''}`)

const DOCS: Record<string, string> = Object.fromEntries([
['edf.pdf', `EDF\nFacture n° 10293847565\nDate de facture : 15/12/2026\nPériode du 10/10/2026 au 10/12/2026\nTotal HT 70,00 €\nTotal TTC 84,20 €\nNet à payer avant le 05/01/2027 : 84,20 €\nPrélèvement automatique`],
['billet.pdf', `Billet électronique\nPassager : A. Martin\nRéférence PNR : X7KQ2P\nTGV 6612 voiture 12\nParis Gare de Lyon → Lyon Part-Dieu\nVendredi 15 janvier 2027 à 08h58 - 10h56\nPlace 45`],
['booking.pdf', `Booking.com\nConfirmation de réservation\nNuméro de réservation : 4839201123\nRiver Lodge\nArrivée le 24 décembre 2026 (à partir de 14:00)\nDépart 25 décembre 2026 (jusqu'à 11:00)\nMontant total 1 250 THB`],
['Planning cuisine.pdf', `Projet cuisine\nPlanning du chantier\n04/01 Démolition\n05/01 Plomberie, 9h\n11/01 Pose des meubles 8h-17h\n15/01 Livraison du plan de travail\n20/01 au plus tard : solde à payer 2 300 €`],
['Notice chaudière.pdf', `Notice d'utilisation\nInstallation et entretien de l'appareil\nAppuyez sur le bouton 3 secondes. Pression 1.5 bar. Voir page 3/4.\nVersion du 12/03/2024`],
['cours.pdf', `Introduction à la photographie\nLa lumière et le cadre. L'ouverture f/2.8 et la vitesse 1/250.`],
['bail.pdf', `CONTRAT DE LOCATION\nEntre le bailleur et le locataire\nFait à Lyon le 1er septembre 2026\nLoyer mensuel : 850 €\nPréavis : à envoyer avant le 1er juin 2027\nLe bail expire le 31 août 2027`],
])
const NOW = new Date(2026, 11, 22, 15)
const doc = (n: string) => readDoc(DOCS[n], n, NOW)

describe('V0.52 : itinéraires d’autres pays et d’autres mises en page', () => {
  it('Maldives : speedboat et hydravion fixes, retour de sortie, temps libre', () => {
    expect(nights('maldives')).toEqual(['2027-01-31 Malé, puis Maafushi | Coral Guesthouse, Maafushi (nuit 1 sur 2)', '2027-02-01 Raies manta et banc de sable | Coral Guesthouse, Maafushi (nuit 2 sur 2)', '2027-02-02 Hydravion vers Baa | Dharavandhoo, île locale'])
    expect(prog('maldives', '2027-01-31')).toContain('16h00-16h45 fixed Speedboat Malé → Maafushi')
    expect(prog('maldives', '2027-02-01')).toEqual(['8h30-13h00 soft Sortie snorkeling', '14h00-18h00 free Après-midi libre', '19h30-21h00 soft Dîner sur la plage'])
    expect(prog('maldives', '2027-02-02')[0]).toBe('9h15-10h00 fixed Hydravion Malé → Baa')
  })
  it('Sri Lanka : le titre garde ses majuscules, le train a ses heures', () => {
    expect(read('srilanka').title).toBe('Sri Lanka')
    expect(prog('srilanka', '2027-08-28')[0]).toBe('8h47-15h30 fixed Train Kandy → Ella')
    expect(prog('srilanka', '2027-08-29')).toContain('15h00-16h00 fixed Van privé vers Mirissa')
  })
  it('Laos écrit librement : « Jour 1 - Samedi 6 mars », heures 08:30, 10h00, 14h', () => {
    expect(read('libre').start).toBe('2027-03-06')
    expect(prog('libre', '2027-03-06')).toEqual(['8h30-10h00 soft Petit-déjeuner au marché', '10h00-11h00 soft Temple Vat Xieng Thong', '14h00-17h00 soft Cascade de Kuang Si'])
    expect(prog('libre', '2027-03-07')).toEqual(['9h00-11h00 fixed Bateau vers Pak Ou'])
    expect(nights('libre')[2]).toBe('2027-03-08 Train pour Vang Vieng | Vang Vieng')
  })
  it('jours numérotés sans date, et carnet en anglais', () => {
    expect(nights('jours').map((x) => x.slice(0, 10))).toEqual(['2027-03-12', '2027-03-13', '2027-03-14'])
    expect(prog('anglais', '2027-03-04')).toEqual(['9h00-10h30 soft Breakfast', '14h30-17h00 fixed Train to Galle'])
  })
  it('un planning de chantier n’est pas un voyage', () => {
    expect(parseTrip(TRIPS.reunion)).toBeNull()
    expect(readDoc(TRIPS.reunion, 'planning.pdf', NOW).type).toBe('planning')
  })
})

describe('V0.52 : lire n’importe quel document', () => {
  it('facture : échéance et montant dû, pas la date d’émission ni la période', () => {
    expect(doc('edf.pdf')).toEqual({ type: 'invoice', dates: [{ day: '2027-01-05', text: 'Net à payer : 84,20 €', deadline: true }], amount: '84,20 €', ref: '10293847565' })
  })
  it('billet et réservation : heures, trajet, référence', () => {
    expect(doc('billet.pdf')).toMatchObject({ type: 'ticket', ref: 'X7KQ2P', dates: [{ day: '2027-01-15', time: '08:58', end: '10:56', text: 'Paris Gare de Lyon → Lyon Part-Dieu' }] })
    expect(doc('booking.pdf')).toMatchObject({ type: 'booking', amount: '1 250 THB', dates: [{ day: '2026-12-24', time: '14:00', text: 'Arrivée' }, { day: '2026-12-25', time: '11:00', text: 'Départ' }] })
  })
  it('planning de projet : chaque date avec son sens, l’année devinée', () => {
    const d = doc('Planning cuisine.pdf')
    expect(d.type).toBe('planning')
    expect(d.dates.map((x) => `${x.day} ${x.time ?? ''}${x.deadline ? ' limite' : ''} ${x.text}`)).toEqual(['2027-01-04  Démolition', '2027-01-05 09:00 Plomberie', '2027-01-11 08:00 Pose des meubles', '2027-01-15  Livraison du plan de travail', '2027-01-20  limite Solde à payer 2 300 €'])
  })
  it('contrat : préavis et fin, pas la date de signature', () => {
    expect(doc('bail.pdf')).toMatchObject({ type: 'contract', amount: '850 €', dates: [{ day: '2027-06-01', deadline: true }, { day: '2027-08-31', deadline: true }] })
  })
  it('notice et cours : aucune date inventée (1.5 bar, page 3/4, 1/250)', () => {
    expect(doc('Notice chaudière.pdf')).toEqual({ type: 'manual', dates: [] })
    expect(doc('cours.pdf')).toEqual({ type: 'other', dates: [] })
  })
  it('anglais, ISO, dates impossibles', () => {
    const d = readDoc('Invoice INV-20931\nDue March 5, 2027\nTotal $120.00\nShipping 2027-03-02 warehouse\n31/02/2027 rien ici', 'invoice.pdf', NOW)
    expect(d).toMatchObject({ type: 'invoice', ref: 'INV-20931' })
    expect(d.dates.map((x) => x.day)).toEqual(['2027-03-02', '2027-03-05'])
  })
  it('un type dit en mots', () => {
    expect(typeInWords('une facture')).toBe('invoice')
    expect(typeInWords('un carton')).toBeUndefined()
  })
})
