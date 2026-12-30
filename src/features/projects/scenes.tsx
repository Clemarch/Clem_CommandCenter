/**
 * Images dessinées des projets (V0.53) : un projet sans couverture a quand même son décor et sa couleur,
 * reconnus à son nom (« Canaries » → la mer, « Déménagement » → une maison). Ta photo passe toujours devant.
 */
import type { CSSProperties, ReactNode } from 'react'
import type { Project } from '../../db/types'
import { stripAccents } from '../../lib/text'
import { useAttachmentUrl } from '../../ui/Attachment'

interface Scene { /** Teinte en clair et en sombre (texte et boutons lisibles sur la carte). */ light: string; dark: string; art: ReactNode }

const hills = (temples: boolean) => (
  <>
    <path fill="#f6b26b" d="M0 0h390v250H0z" /><path fill="#f9c98a" d="M0 0h390v110H0z" /><circle cx="292" cy="92" r="34" fill="#fff0cf" />
    <path fill="#3f8c84" d="M0 150Q60 95 120 128T240 112T390 140V250H0z" /><path fill="#1f6f69" d="M0 178Q80 138 170 168T390 160V250H0z" />
    {temples && <path fill="#0d4a47" d="M236 196l22-40 6-34 3-26 3 26 6 34 22 40zM200 200l14-24 4-20 4 20 14 24zM300 200l14-24 4-20 4 20 14 24z" />}
    <path fill="#0d4a47" d="M0 205Q110 178 220 198T390 192V250H0z" />
  </>
)

const waves = (sky: string, a: string, b: string, c: string) => (
  <>
    <path fill={sky} d="M0 0h390v250H0z" /><circle cx="270" cy="74" r="30" fill="#fff" opacity=".75" /><path fill={a} d="M0 126Q110 76 220 118T390 98V250H0z" />
    <path fill={b} d="M0 164Q120 120 230 156T390 140V250H0z" /><path fill={c} d="M0 200Q130 168 240 192T390 182V250H0z" />
  </>
)

const SCENES = {
  temple: { light: '#0d4a47', dark: '#6cc9bd', art: hills(true) },
  travel: { light: '#0d4a47', dark: '#6cc9bd', art: hills(false) },
  sea: {
    light: '#075f73', dark: '#66c9de', art: (
      <>
        <path fill="#8fdcea" d="M0 0h390v250H0z" /><circle cx="110" cy="70" r="26" fill="#fff6d8" /><path fill="#17a2b8" d="M0 110h390v140H0z" />
        <path fill="#0c7f96" d="M0 128Q100 118 200 128T390 124V250H0z" /><path fill="#f5dfae" d="M190 128q90-30 200-6v10q-100 8-200-4z" />
        <path transform="translate(-50 0)" fill="none" stroke="#0a5c4f" strokeWidth="5" strokeLinecap="round" d="M318 116Q314 84 330 56M330 56q-22-10-36 6M330 56q-10-22-30-20M330 56q18-20 36-8M330 56q22 0 28 20" />
        <path fill="#075f73" d="M0 176Q100 160 200 176T390 170V250H0z" />
      </>
    ),
  },
  app: {
    light: '#1b45bd', dark: '#92adff', art: (
      <>
        <path fill="#2456e6" d="M0 0h390v250H0z" /><circle cx="264" cy="96" r="112" fill="#3f6ff2" /><circle cx="264" cy="96" r="78" fill="#2456e6" />
        <path fill="none" stroke="#fff" strokeWidth="10" strokeLinecap="round" d="M208 96a56 56 0 1 1 98 37" /><path stroke="#fff" strokeWidth="8" strokeLinecap="round" d="M264 96l28-30" /><circle cx="264" cy="96" r="9" fill="#fff" />
      </>
    ),
  },
  photo: {
    light: '#8c2f4b', dark: '#f29ab5', art: (
      <>
        <path fill="#8c2f4b" d="M0 0h390v250H0z" />
        <g transform="translate(18 6) scale(.8)">
          <g transform="rotate(-9 258 96)"><rect x="206" y="34" width="104" height="124" rx="6" fill="#fff" /><path fill="#f0a07c" d="M214 42h88v84h-88z" /></g>
          <g transform="rotate(7 326 110)"><rect x="274" y="48" width="104" height="124" rx="6" fill="#fff" /><path fill="#3f8c84" d="M282 56h88v84h-88z" /><path fill="#0d4a47" d="M282 140l32-36 20 18 20-26 16 28v16z" /></g>
        </g>
      </>
    ),
  },
  home: {
    light: '#8a3f1d', dark: '#f2ab86', art: (
      <>
        <path fill="#f3c7a6" d="M0 0h390v250H0z" /><circle cx="96" cy="70" r="24" fill="#fff3df" /><path fill="#b5582d" d="M180 96l84-58 84 58z" /><path fill="#fbe9da" d="M196 96h136v90H196z" />
        <path fill="#8a3f1d" d="M250 128h32v58h-32z" /><path fill="#8fc3cf" d="M210 112h26v26h-26zM296 112h26v26h-26z" /><path fill="#8a3f1d" d="M0 178Q120 158 230 174T390 170V250H0z" />
      </>
    ),
  },
  sport: {
    light: '#6b3a00', dark: '#ffb866', art: (
      <>
        <path fill="#ffb24d" d="M0 0h390v250H0z" /><circle cx="80" cy="74" r="28" fill="#fff0cf" /><path fill="#e07a1f" d="M120 170L236 44l58 66 26-28 70 88v80H120z" /><path fill="#fff" d="M236 44l28 32-14 10-12-8-14 12-14-14z" />
        <path fill="#6b3a00" d="M0 176Q130 150 240 172T390 162V250H0z" />
      </>
    ),
  },
  party: {
    light: '#6a2f7a', dark: '#dda6ec', art: (
      <>
        <path fill="#6a2f7a" d="M0 0h390v250H0z" /><path fill="#f7a8c4" d="M214 78h110v78H214z" /><path fill="#fff" d="M260 78h18v78h-18zM206 64h126v20H206z" /><path fill="none" stroke="#fff" strokeWidth="7" d="M269 64q-34-34-40-12t40 12q34-34 40-12t-40 12" />
        <g fill="#ffd38a"><circle cx="150" cy="60" r="6" /><circle cx="120" cy="112" r="4" /><circle cx="180" cy="118" r="5" /></g>
      </>
    ),
  },
  study: {
    light: '#4a3f9a', dark: '#b9b0ff', art: (
      <>
        <path fill="#4a3f9a" d="M0 0h390v250H0z" /><path fill="#8f84e0" d="M210 116h120v24H210z" /><path fill="#ffcf8f" d="M222 90h104v26H222z" /><path fill="#fff" d="M214 64h100v26H214z" /><path fill="#6a5fc4" d="M226 64h12v26h-12zM300 90h12v26h-12zM224 116h12v24h-12z" /><path fill="#372d7c" d="M0 140h390v110H0z" />
      </>
    ),
  },
  art: {
    light: '#7a2f5c', dark: '#eda3cd', art: (
      <>
        <path fill="#f3b9c9" d="M0 0h390v250H0z" /><path fill="#fff4ea" d="M262 34c56 0 98 30 98 70 0 26-22 34-42 32-16-2-26 6-20 20 6 16-8 26-34 26-56 0-100-32-100-74s44-74 98-74z" />
        <g><circle cx="214" cy="92" r="12" fill="#e2604f" /><circle cx="246" cy="66" r="12" fill="#f2ae3c" /><circle cx="288" cy="66" r="12" fill="#3f8c84" /><circle cx="322" cy="92" r="12" fill="#2456e6" /></g>
        <path fill="none" stroke="#7a2f5c" strokeWidth="9" strokeLinecap="round" d="M120 172l70-92" /><path fill="#7a2f5c" d="M0 190Q110 168 220 186T390 180V250H0z" />
      </>
    ),
  },
  // Décors neutres : un projet au nom inconnu n'a pas l'air de parler d'autre chose (« Loisir » avait une maison)
  duneA: { light: '#5a4a1f', dark: '#e3c878', art: waves('#f4e3b4', '#e6c876', '#b8923a', '#5a4a1f') },
  duneB: { light: '#2f4a6b', dark: '#9fc3ea', art: waves('#d5e4f3', '#a4c3e2', '#5e88b4', '#2f4a6b') },
  duneC: { light: '#4c5a2c', dark: '#c3d592', art: waves('#e7edcf', '#c2d190', '#869a4c', '#4c5a2c') },
} satisfies Record<string, Scene>
type SceneId = keyof typeof SCENES

const WORDS: Array<[SceneId, RegExp]> = [
  ['temple', /\b(thailande?|laos|vietnam|cambodge|birmanie|malaisie|asie|maroc|egypte|perou|japon|tokyo|kyoto|bali|indonesie|inde|nepal|chine|coree)\b/],
  ['sea', /\b(canaries|maldives?|sri lanka|iles?|plages?|mer|plongee|croisiere|bateau|bretagne|corse|grece|philippines|polynesie|antilles|surf|voile)\b/],
  ['art', /\b(loisirs?|dessins?|peinture|aquarelle|croquis|art|arts|creati(?:f|on)s?|hobby|bricolage|couture|musique|guitare|piano)\b/],
  ['photo', /\b(photos?|vlogs?|diaporamas?|videos?|films?|montage|instagram|youtube|albums?)\b/],
  ['app', /\b(ia|app|apps|application|cockpit|sites?|web|code|logiciel|dashboard|boulot|travail|job|business|boite|entreprise|client|admin|impots?|dossier)\b/],
  ['home', /\b(maison|appart|appartement|demenagement|travaux|renovation|jardin|cuisine|deco|meubles?|achat immobilier)\b/],
  ['sport', /\b(sport|course|marathon|trail|escalade|velo|muscu|rando|randonnee|montagne|ski|forme|sante)\b/],
  ['party', /\b(anniversaire|mariage|noel|fete|cadeaux?|soiree|evjf|evg|bapteme|surprise)\b/],
  ['study', /\b(etudes?|cours|formation|examen|concours|these|memoire|livres?|lecture|langue|anglais|diplome|apprendre)\b/],
  ['travel', /\b(voyage|road ?trip|vacances|sejour|week ?end|tour|visite)\b/],
]
/** Sans mot reconnu : toujours le même décor pour un projet, d'après son identifiant. */
const FALLBACK: SceneId[] = ['duneA', 'duneB', 'duneC']

export function sceneId(p: Pick<Project, 'id' | 'name'>, trip = false): SceneId {
  const name = stripAccents(p.name.toLowerCase())
  const hit = WORDS.find(([, re]) => re.test(name))?.[0]
  if (hit) return hit
  if (trip) return 'travel'
  return FALLBACK[[...p.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % FALLBACK.length]
}

/** Variables CSS de la teinte, à poser sur un élément de classe `pj`. */
export function tint(p: Pick<Project, 'id' | 'name'>, trip = false): CSSProperties {
  const s = SCENES[sceneId(p, trip)]
  return { '--pj-l': s.light, '--pj-d': s.dark } as CSSProperties
}
export const solid = (p: Pick<Project, 'id' | 'name'>, trip = false) => SCENES[sceneId(p, trip)].light

/** La couverture : ta photo si tu en as choisi une, sinon le décor dessiné. `square` cadre le motif (vignettes). */
export function Cover({ p, trip, square, className = '' }: { p: Project; trip?: boolean; square?: boolean; className?: string }) {
  const { url } = useAttachmentUrl(p.coverAttachmentId)
  if (url) return <img src={url} alt="" className={`object-cover ${className}`} />
  return <svg aria-hidden="true" viewBox={square ? '172 0 180 180' : '0 0 390 250'} preserveAspectRatio="xMidYMid slice" className={`block ${className}`}>{SCENES[sceneId(p, trip)].art}</svg>
}
