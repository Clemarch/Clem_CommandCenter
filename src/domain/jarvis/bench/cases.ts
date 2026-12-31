/**
 * Banc d'essai (V0.75) : des données inventées, toujours les mêmes, un jour fixe (mercredi 10 mars 2027, 10 h),
 * et ce qu'un bon assistant ferait de chaque phrase ou entrée. Aucune donnée réelle ici : ce fichier est public.
 */
import type { CockpitDB } from '../../../db/schema'
import type { List, ListItem, Note, Project, Resolution, Task } from '../../../db/types'
import type { PageRead } from '../link'
import type { Want } from './facts'

export interface BenchCase {
  id: string
  /** La phrase, ou le nom court de l'entrée. */
  said: string
  via: 'bar' | 'inbox'
  want: Want[]
  /** Actions en plus tolérées. */
  may?: string[]
  /** Question : ce que la réponse doit contenir (« a|b » : l'un des deux). */
  says?: string[]
  /** V1.02, conseil : ces étapes, dans cet ordre (« a|b » : l'un des deux), rattachées à ce qui est gardé. */
  steps?: string[]
  /** Entrée de l'Inbox. */
  item?: { kind: 'text' | 'link' | 'photo'; text?: string; url?: string }
  page?: PageRead
  attached?: { kind: 'pdf' | 'url' | 'image'; label: string; url?: string; text: string }
  focus?: Array<{ type: string; id: string; label: string; auto?: boolean }>
  /** Un de tes exemples : rejoué sur une copie de tes données, à la date d'origine. */
  mine?: boolean
  at?: string
}

/** Mercredi 10 mars 2027, 10 h, heure de l'appareil. */
export const BENCH_NOW = () => new Date(2027, 2, 10, 10, 0)
const at = (day: number, h = 9, m = 0) => new Date(2027, 2, day, h, m).toISOString()

export async function seedWorld(db: CockpitDB): Promise<void> {
  const base = { createdAt: at(1), updatedAt: at(1) }
  const project = (id: string, name: string, order: number, more: Partial<Project> = {}): Project => ({ ...base, id, name, order, status: 'active', description: '', ...more })
  const list = (id: string, name: string, order: number): List => ({ ...base, id, name, slug: id.slice(2), order, builtIn: id === 'l-courses', mirrorToReminders: false })
  const item = (id: string, listId: string, text: string): ListItem => ({ ...base, id, listId, text, done: false, order: 0 })
  const task = (id: string, title: string, more: Partial<Task> = {}): Task => ({ ...base, id, title, kind: 'task', status: 'active', importance: 1, importanceSource: 'auto', urgency: 1, urgencySource: 'auto', snoozeCount: 0, tags: [], ...more } as Task)
  const note = (id: string, title: string, body: string, projectId?: string): Note => ({ ...base, id, title, body, tags: [], attachmentIds: [], keywords: [], ...(projectId ? { projectId } : {}) })
  const res = (id: string, name: string, order: number, description: string): Resolution => ({ ...base, id, name, slug: id.slice(2), order, description })
  await Promise.all(db.tables.map((t) => t.clear()))
  await db.projects.bulkAdd([
    project('p-lyon', 'Week-end à Lyon', 0, { startDate: at(26), targetDate: at(28) }), project('p-potager', 'Potager du balcon', 1),
    project('p-cuisine', 'Rénovation cuisine', 2), project('p-photo', 'Atelier photo', 3),
  ])
  await db.lists.bulkAdd([list('l-courses', 'Courses', 0), list('l-cadeaux', 'Idées cadeaux', 1), list('l-films', 'Films à voir', 2), list('l-restos', 'Restaurants à tester', 3), list('l-livres', 'Livres à lire', 4), list('l-guitare', 'Recommandations guitare', 5), list('l-recettes', 'Recettes', 6)])
  await db.listItems.bulkAdd([item('i-riz', 'l-courses', 'Riz'), item('i-savon', 'l-courses', 'Savon'), item('i-film', 'l-films', 'Le Voyage de Chihiro'), item('i-resto', 'l-restos', 'La Table du Marché'),
    // Un ordre volontairement mauvais : le plus dur d'abord
    { ...item('i-solo', 'l-guitare', 'Solo de blues rapide'), kind: 'video', summary: 'Bends et vibrato à 140 bpm, demande une main gauche déliée.' }, { ...item('i-barre', 'l-guitare', 'Réussir le fa barré'), kind: 'video', summary: 'Le premier accord barré, quand les accords ouverts passent bien.' },
    { ...item('i-accords', 'l-guitare', 'Trois accords ouverts'), kind: 'video', summary: 'Mi mineur, sol et do, pour un tout premier morceau.' },
    { ...item('i-dahl', 'l-recettes', 'Dahl de lentilles'), kind: 'recipe', summary: '30 minutes, sans viande.' }, { ...item('i-lasagnes', 'l-recettes', 'Lasagnes maison'), kind: 'recipe', summary: '2 heures, pour six, avec du bœuf.' }])
  await db.tasks.bulkAdd([
    task('t-garage', 'Appeler le garage pour la révision', { dueAt: at(11, 10), timed: true }), task('t-hotel', 'Réserver l’hôtel à Lyon', { projectId: 'p-lyon', dueAt: at(12) }),
    task('t-terreau', 'Commander le terreau', { projectId: 'p-potager', dueAt: at(8) }), task('t-devis', 'Demander trois devis pour le plan de travail', { projectId: 'p-cuisine', dueAt: at(16) }),
    task('t-colis', 'Renvoyer le colis de chaussures', { hardDeadline: at(15, 18), dueAt: at(12) }), task('t-photos', 'Trier les photos de janvier', { projectId: 'p-photo' }),
  ])
  await db.notes.bulkAdd([
    note('n-mesures', 'Mesures de la cuisine', 'Plan de travail : 2,40 m sur 62 cm.\nHauteur sous meuble : 58 cm.', 'p-cuisine'),
    note('n-semis', 'Semis de mars', 'Tomates cerises, basilic, persil. À garder au chaud jusqu’à mi-avril.', 'p-potager'),
    note('n-photo', 'Réglages appareil photo', 'Portrait : grande ouverture. Paysage : f/8.', 'p-photo'),
  ])
  await db.resolutions.bulkAdd([res('r-sport', 'Sport', 0, 'Course, natation…'), res('r-culture', 'Culture', 1, 'Cinéma, théâtre, musées…'), res('r-lecture', 'Lecture', 2, 'Livres, articles longs…')])
  const ev = (id: string, title: string, s: string, e: string, location?: string) => ({ id, title, start: s, end: e, calendar: 'Personnel', ...(location ? { location } : {}) })
  await db.meta.bulkPut([
    { key: 'calendarList', value: { at: at(10), cals: [{ id: 'c-perso', title: 'Personnel', isDefault: true }, { id: 'c-travail', title: 'Travail' }] } },
    { key: 'calendar', value: { at: at(10), events: [ev('e-point', 'Point avec Karim', at(10, 14), at(10, 15)), ev('e-dentiste', 'Dentiste', at(11, 9), at(11, 9, 45), '12 rue des Lilas'), ev('e-train', 'Train pour Lyon', at(26, 8), at(26, 10), 'Gare de Lyon')] } },
  ])
}

const bar = (id: string, said: string, want: Want[], more: Partial<BenchCase> = {}): BenchCase => ({ id, said, via: 'bar', want, ...more })
const Q: Want[] = [{ do: 'question' }]

/** Des demandes courantes. */
export const PHRASES: BenchCase[] = [
  bar('non', 'non laisse tomber', []),
  bar('merci', 'merci Jarvis', []),
  bar('demain', 'qu’est-ce que j’ai demain ?', Q, { says: ['dentiste', 'garage'] }),
  bar('retard', 'qu’est-ce qui est en retard ?', Q, { says: ['terreau'] }),
  bar('mesure', 'quelle est la profondeur du plan de travail ?', Q, { says: ['62'] }),
  bar('verifie', 'tu as bien noté le train pour Lyon ?', Q, { says: ['26|vendredi'] }),
  bar('dejeuner', 'déjeuner avec Nora vendredi à 12h30 au Petit Zinc', [{ do: 'event', title: 'nora', date: '2027-03-12', time: '12:30', place: 'petit zinc' }]),
  bar('plombier', 'appeler le plombier demain à 11h', [{ do: 'task', title: 'plombier', date: '2027-03-11', time: '11:00' }]),
  bar('deadline', 'rappelle-moi de déclarer les travaux avant le 20, c’est important', [{ do: 'task', title: 'travaux', deadline: '2027-03-20' }]),
  bar('courses', 'ajoute du lait et des œufs aux courses', [{ do: 'listAdd', list: 'courses', items: ['lait', 'oeuf'] }]),
  bar('sauf', 'mets du lait dans les courses mais pas de beurre', [{ do: 'listAdd', list: 'courses', items: ['lait'] }]),
  bar('recette', 'ajoute dans les courses ce qu’il faut pour des crêpes pour quatre', [{ do: 'listAdd', list: 'courses', items: ['farine', 'oeuf', 'lait'] }]),
  bar('double', 'rappelle-moi d’appeler Sam ce soir et ajoute du pain aux courses', [{ do: 'task', title: 'sam', date: '2027-03-10' }, { do: 'listAdd', list: 'courses', items: ['pain'] }]),
  bar('flou', 'faudrait que je pense à réserver le restaurant pour l’anniversaire de Léa vendredi, assez urgent', [{ do: 'task', title: 'restaurant' }]),
  bar('fait', 'c’est bon j’ai commandé le terreau', [{ do: 'complete', target: 'terreau' }]),
  bar('report', 'repousse les devis à lundi', [{ do: ['snooze', 'edit'], target: 'devis', date: '2027-03-15' }]),
  bar('range', 'mets la tâche du colis dans le projet cuisine', [{ do: 'edit', target: 'colis', project: 'cuisine' }]),
  bar('supprime', 'supprime la tâche des photos de janvier', [{ do: 'delete', target: 'photos' }]),
  bar('rdv', 'décale le dentiste à 11h', [{ do: 'eventEdit', target: 'dentiste', date: '2027-03-11', time: '11:00' }]),
  bar('plans', 'finalement on a changé les plans : jeudi je vois Karim à 9h au bureau, supprime le dentiste et corrige le calendrier', [{ do: 'eventDelete', target: 'dentiste' }, { do: 'event', title: 'karim', date: '2027-03-11', time: '09:00' }]),
  bar('ailleurs', 'associe tous les objets du projet photo au projet potager', [{ do: 'moveAll', items: ['photos de janvier', 'Réglages'], project: 'potager' }]),
  bar('note', 'note pour le potager : arroser les tomates le matin, jamais les feuilles', [{ do: ['note', 'noteEdit'], project: 'potager', text: 'tomates' }]),
  bar('complete', 'ajoute à la note des mesures que la crédence fait 45 cm', [{ do: 'noteEdit', target: 'mesures', text: '45' }]),
  bar('projet', 'crée un projet Dessin avec une première tâche pour acheter un carnet', [{ do: 'project', title: 'dessin' }, { do: 'task', title: 'carnet', project: 'dessin' }]),
  bar('sport', 'j’ai fait 30 minutes de course', [{ do: 'increment', target: 'sport' }]),
  bar('retiens', 'retiens que je préfère être relancé le matin', [{ do: 'remember', text: 'matin' }]),
  bar('journee', 'organise ma journée', [{ do: ['question', 'planDay'] }]),
  bar('imprevu', 'replanifie, j’ai eu un imprévu', [{ do: ['question', 'replan'] }]),
  bar('protege', 'protège mes matinées de 9h à 11h30 en semaine', [{ do: 'deepWork' }]),
  bar('bilan', 'fais-moi le bilan', [{ do: 'digest' }]),
  bar('attente', 'j’attends la réponse de Karim pour les dates de l’atelier, relance-moi lundi', [{ do: ['waiting', 'task'], title: 'karim', date: '2027-03-15' }]),
  bar('decoupe', 'découpe la tâche des devis en étapes', [{ do: 'breakdown', target: 'devis' }]),
  bar('veille', 'rappelle-moi la veille du train de préparer mon sac', [{ do: 'task', title: 'sac', date: '2027-03-25' }]),
  bar('conseil-ordre', 'je voudrais me mettre à la guitare, dans quel ordre je prends mes vidéos ?', Q, { steps: ['accords', 'barr', 'solo'] }),
  bar('conseil-choix', 'qu’est-ce que je peux cuisiner vite ce soir sans viande ?', Q, { steps: ['dahl'] }),
  bar('conseil-rien', 'comment débuter la poterie ?', Q, { steps: [] }),
  bar('film', 'faut que je voie Drive My Car', [{ do: 'listAdd', list: 'films', items: ['drive my car'] }]),
]

const inbox = (id: string, said: string, item: NonNullable<BenchCase['item']>, want: Want[], more: Partial<BenchCase> = {}): BenchCase => ({ id, said, via: 'inbox', item, want, ...more })
const link = (id: string, said: string, path: string, p: { title: string; text: string; site?: string; insta?: 'reel' | 'post' }, want: Want[], more: Partial<BenchCase> = {}): BenchCase => {
  const url = p.insta ? `https://www.instagram.com/${p.insta === 'reel' ? 'reel' : 'p'}/${path}/` : `https://${path}`
  return inbox(id, said, { kind: 'link', text: url, url }, want, { page: { url, kind: p.insta ? 'instagram' : 'web', title: p.title, ...(p.site ? { site: p.site } : {}), text: p.text, ...(p.insta ? { media: p.insta } : {}) }, ...more })
}
const shot = (id: string, said: string, read: string, want: Want[], more: Partial<BenchCase> & { legend?: string } = {}): BenchCase => {
  const { legend = '', ...rest } = more
  return inbox(id, said, { kind: 'photo', text: `${legend}\n— lu sur l’image —\n${read}` }, want, rest)
}
const text = (id: string, t: string, want: Want[], more: Partial<BenchCase> = {}) => inbox(id, t, { kind: 'text', text: t }, want, more)
const share = (id: string, said: string, consigne: string, contenu: string, want: Want[], more: Partial<BenchCase> = {}) => inbox(id, said, { kind: 'text', text: `Jarvis ${consigne}\n---\n${contenu}` }, want, more)
const KEEP = ['note', 'noteEdit', 'listAdd']

/** Des liens, des captures, des recommandations et des notes, comme ils arrivent dans l'Inbox. */
export const ENTRIES: BenchCase[] = [
  link('l-resto', 'Lien : un restaurant', 'CxResto01', { insta: 'post', title: 'Brasserie Ondine (@brasserie.ondine)', text: 'Poissons grillés et vins de Loire, 14 quai des Brumes, Nantes. Ouvert du mardi au samedi, 19h à 23h. Menu à 32 €. Réservation conseillée.' }, [{ do: 'listAdd', list: 'restaurants', items: ['ondine'], text: 'quai des brumes|nantes' }], { may: ['note'] }),
  link('l-film', 'Lien : un film', 'cine.example/perfect-days', { title: 'Perfect Days, de Wim Wenders', site: 'Ciné', text: 'Film de Wim Wenders avec Koji Yakusho, 2023, durée 2h04. Un homme entretient les toilettes publiques de Tokyo et trouve la beauté dans la routine. Disponible en VOD.' }, [{ do: 'listAdd', list: 'films', items: ['perfect days'] }]),
  link('l-livre', 'Lien : un livre', 'librairie.example/le-mur-invisible', { title: 'Le Mur invisible, Marlen Haushofer', site: 'Librairie', text: 'Roman, Actes Sud, 9,70 €. Une femme se réveille seule derrière un mur invisible, en pleine montagne. Un classique, 352 pages.' }, [{ do: 'listAdd', list: 'livres', items: ['mur invisible'] }]),
  link('l-recette', 'Lien : une recette', 'cuisine.example/shakshuka', { title: 'Shakshuka facile', site: 'Cuisine', text: 'Pour 2 personnes, 25 minutes. Ingrédients : 4 œufs, 400 g de tomates concassées, 1 poivron rouge, 1 oignon, cumin, paprika. Faire revenir l’oignon et le poivron, ajouter les tomates, casser les œufs et couvrir 6 minutes.' }, [{ do: 'note', title: 'shakshuka', text: 'poivron' }], { may: ['listAdd'] }),
  link('l-concert', 'Lien : un concert daté', 'salle.example/concert', { title: 'Quatuor Mirage en concert', site: 'La Grande Salle', text: 'Le Quatuor Mirage joue Ravel et Debussy le samedi 20 mars 2027 à 20h30, La Grande Salle, 5 place du Théâtre. Billets à 24 €, ouverture des portes à 20h.' }, [{ do: 'event', title: 'mirage', date: '2027-03-20', time: '20:30', place: 'grande salle|place du th' }], { may: ['task', ...KEEP] }),
  link('l-lyon', 'Lien : une adresse à Lyon', 'CxLyon02', { insta: 'reel', title: 'Nos 3 traboules préférées (@balades.lyon)', text: 'Trois traboules à voir dans le Vieux Lyon : la Longue Traboule au 54 rue Saint-Jean, la cour des Voraces sur les pentes, et le 27 rue du Bœuf. Gratuit, à faire le matin.' }, [{ do: ['note', 'listAdd', 'list', 'noteEdit'], text: 'saint-jean|voraces|traboule' }], { may: ['list', ...KEEP] }),
  link('l-potager', 'Lien : un conseil de jardinage', 'jardin.example/tomates-en-pot', { title: 'Réussir ses tomates en pot', site: 'Jardin', text: 'Un pot de 30 cm minimum, un tuteur, du terreau riche. Pincer les gourmands chaque semaine. Rempoter mi-avril, sortir après les gelées, vers le 15 mai.' }, [{ do: ['note', 'noteEdit'], project: 'potager', text: '30 cm|gourmands' }], { may: ['task'] }),
  link('l-produit', 'Lien : un objet à offrir', 'boutique.example/lampe', { title: 'Lampe de lecture nomade', site: 'Boutique', text: 'Lampe rechargeable, 3 intensités, 39 €. Une idée de cadeau pour les grands lecteurs. Livraison en 48 h.' }, [{ do: 'listAdd', list: 'cadeaux', items: ['lampe'] }]),
  link('l-cuisine', 'Lien : un plan de travail', 'materiaux.example/plan-chene', { title: 'Plan de travail en chêne massif', site: 'Matériaux', text: 'Chêne massif huilé, épaisseur 38 mm, 145 € le mètre. Découpe sur mesure. Livraison sous 3 semaines.' }, [{ do: ['note', 'noteEdit'], project: 'cuisine', text: '145|38 mm' }], { may: ['task'] }),
  link('l-photo', 'Lien : un cours de photo', 'CxPhoto03', { insta: 'reel', title: 'La règle des tiers en 30 secondes (@photo.simple)', text: 'Active la grille, pose l’horizon sur une ligne, le sujet sur une intersection. Pour un portrait, les yeux sur la ligne du haut.' }, [{ do: ['note', 'noteEdit'], project: 'photo', text: 'horizon|grille' }]),
  link('l-inscription', 'Lien : une inscription avant une date', 'asso.example/atelier', { title: 'Atelier compost', site: 'Association du quartier', text: 'Atelier compost gratuit le dimanche 21 mars 2027 à 10h, jardin partagé, 8 allée des Tilleuls. Inscription obligatoire avant le 17 mars.' }, [{ do: 'event', title: 'compost', date: '2027-03-21', time: '10:00', place: 'tilleuls|jardin partag' }, { do: 'task', title: 'inscri', deadline: '2027-03-17' }], { may: KEEP }),
  link('l-article', 'Lien : un article à lire', 'revue.example/sommeil', { title: 'Pourquoi nous dormons moins bien au printemps', site: 'Revue', text: 'Le passage à l’heure d’été, la lumière du soir et les pollens perturbent le sommeil. Les chercheurs conseillent d’avancer le coucher de 15 minutes par jour la semaine d’avant.' }, [{ do: ['note', 'listAdd'], text: 'sommeil|dorm|coucher' }]),

  shot('c-billet', 'Capture : un billet de train', 'SNCF · TGV INOUI 6615\nven. 26 mars 2027\nParis Gare de Lyon 07:58 → Lyon Part-Dieu 09:56\nVoiture 7, place 42\nRéférence dossier XKDFRT', [{ do: ['event', 'eventEdit'], date: '2027-03-26', time: '07:58' }], { may: ['task', ...KEEP] }),
  shot('c-hotel', 'Capture : une réservation d’hôtel', 'Réservation confirmée\nHôtel des Canuts, 10 rue de la Tourette, 69001 Lyon\nArrivée : vendredi 26 mars 2027 à partir de 15h\nDépart : dimanche 28 mars 2027 avant 11h\nTotal : 212 €, à régler sur place', [{ do: 'event', title: 'canuts|hôtel', date: '2027-03-26' }], { may: ['task', 'complete', 'event', ...KEEP] }),
  shot('c-facture', 'Capture : une facture à payer', 'Facture n° 2027-118\nMenuiserie Bertin\nAcompte plan de travail : 380,00 €\nÀ régler avant le 19 mars 2027 par virement', [{ do: 'task', title: 'bertin|acompte|facture', deadline: '2027-03-19', project: 'cuisine' }], { may: KEEP }),
  shot('c-message', 'Capture : une invitation reçue', 'Messages · Inès\nCoucou ! On fait une crémaillère samedi 13 à partir de 19h30, 3 rue des Orfèvres. Tu viens ?', [{ do: 'event', title: 'crémaillère|inès', date: '2027-03-13', time: '19:30', place: 'orf' }], { may: ['task', 'waiting'] }),
  shot('c-colis', 'Capture : un colis à retirer', 'Votre colis est disponible\nPoint relais Tabac du Centre, 2 place de la Mairie\nÀ retirer avant le 16 mars 2027\nCode de retrait : 481 902', [{ do: 'task', title: 'colis', text: '481 902|481902' }], { may: KEEP }),
  shot('c-reco', 'Capture : trois films conseillés', 'Notes · Films de Malik\nPast Lives\nAnatomie d’une chute\nLe Règne animal', [{ do: 'listAdd', list: 'films', items: ['past lives', 'anatomie', 'gne animal'] }]),
  shot('c-expo', 'Capture : une affiche d’exposition', 'Lumières du Nord\nExposition de photographie\nDu 5 mars au 30 mai 2027\nMusée du Quai, tous les jours sauf lundi, 10h-18h\nEntrée 9 €', [{ do: ['task', 'listAdd', 'note', 'event'], text: 'lumi' }], { may: ['task', 'event', ...KEEP] }),
  shot('c-liste', 'Capture : une liste de courses', 'Il manque :\n- café\n- citrons\n- papier cuisson', [{ do: 'listAdd', list: 'courses', items: ['caf', 'citron', 'papier'] }], { legend: 'pour les courses' }),
  shot('c-mesure', 'Photo : des cotes au mur', 'Mur nord : 3,12 m\nPrise à 1,10 m du sol\nArrivée d’eau à 40 cm', [{ do: ['note', 'noteEdit'], project: 'cuisine', text: '3,12' }], { legend: 'cotes cuisine' }),
  shot('c-horaire', 'Capture : un rendez-vous déplacé', 'Cabinet dentaire des Lilas\nVotre rendez-vous du jeudi 11 mars à 9h00 est déplacé au lundi 15 mars à 16h15.', [{ do: 'eventEdit', target: 'dentiste', date: '2027-03-15', time: '16:15' }], { may: ['task'] }),

  share('s-reco', 'Partage : une recommandation', '', 'Salut ! Pour Lyon va absolument manger chez Daniel et Denise, le bouchon rue de Créqui. Et monte à Fourvière au coucher du soleil.', [{ do: ['note', 'listAdd', 'list', 'noteEdit'], text: 'daniel|fourvi' }], { may: ['list', ...KEEP] }),
  share('s-vol', 'Partage : une réunion', 'mets ça dans l’agenda', 'Réunion de copropriété le jeudi 18 mars 2027 à 18h30, salle polyvalente, 1 rue du Moulin. Ordre du jour : ravalement.', [{ do: 'event', title: 'copropri', date: '2027-03-18', time: '18:30', place: 'moulin|polyvalente' }], { may: ['task'] }),
  share('s-note', 'Partage : à garder en note', 'note ça pour la atelier photo', 'Vitesse minimale à main levée : l’inverse de la focale. À 50 mm, au moins 1/50 s.', [{ do: ['note', 'noteEdit'], project: 'photo', text: '1/50' }]),
  share('s-taches', 'Partage : des tâches à extraire', 'crée les tâches', 'Pour la cuisine il reste à : choisir la couleur des façades, commander l’évier, prendre rendez-vous avec l’électricien.', [{ do: 'task', title: 'façade|couleur', project: 'cuisine' }, { do: 'task', title: 'évier', project: 'cuisine' }, { do: 'task', title: 'électricien', project: 'cuisine' }]),
  share('s-message', 'Partage : une conversation', '', 'Karim : tu peux m’envoyer le programme de l’atelier avant vendredi ?\nMoi : oui je te l’envoie jeudi\nKarim : top merci', [{ do: 'task', title: 'programme|karim', date: '2027-03-11' }], { may: KEEP }),
  share('s-pub', 'Partage : une simple publicité', '', 'SOLDES ! -20 % sur tout le site ce week-end avec le code PRINTEMPS. Voir conditions sur le site. Se désabonner.', [], { may: ['note'] }),
  share('s-adresse', 'Partage : une adresse', 'garde ça', 'Café Lenoir, 22 rue des Archives. Super brunch le dimanche, pas de réservation.', [{ do: 'listAdd', list: 'restaurants', items: ['lenoir'], text: 'archives' }], { may: ['note'] }),
  share('s-recette', 'Partage : ce qu’il faut acheter', 'ajoute les ingrédients aux courses', 'Dahl de lentilles : 250 g de lentilles corail, 1 boîte de lait de coco, 1 oignon, gingembre, curcuma.', [{ do: 'listAdd', list: 'courses', items: ['lentille', 'coco', 'oignon', 'gingembre'] }]),

  text('t-gants', 'mettre mes gants demain 8h30', [{ do: 'task', title: 'gants', date: '2027-03-11', time: '08:30' }]),
  text('t-courses', 'courses : lait, pâtes', [{ do: 'listAdd', list: 'courses', items: ['lait', 'pâtes'] }]),
  text('t-idee', 'Jarvis idée cadeau pour Paul : un tablier de cuisine', [{ do: 'listAdd', list: 'cadeaux', items: ['tablier'] }]),
  text('t-dictee', 'Jarvis euh alors demain faut que je passe à la pharmacie euh non après-demain plutôt', [{ do: 'task', title: 'pharmacie', date: '2027-03-12' }]),
  text('t-note', 'Jarvis note pour Lyon que le musée des Confluences ferme le lundi', [{ do: ['note', 'noteEdit'], project: 'lyon', text: 'confluences' }]),
  text('t-multi', 'Jarvis rappelle-moi vendredi de rendre les clés à Zoé et mets du café dans les courses', [{ do: 'task', title: 'clés|zoé', date: '2027-03-12' }, { do: 'listAdd', list: 'courses', items: ['café'] }]),
  text('t-rdv', 'Jarvis rendez-vous ostéo mardi 16 mars à 17h', [{ do: 'event', title: 'osté', date: '2027-03-16', time: '17:00' }]),
  text('t-livre', 'Jarvis Nora me conseille de lire Les Années d’Annie Ernaux', [{ do: 'listAdd', list: 'livres', items: ['les années'] }]),
]

export const BASE_CASES: BenchCase[] = [...PHRASES, ...ENTRIES]
