// V0.40 : budget de démarrage. Le fichier chargé au lancement (index-*.js) ne doit pas grossir sans qu'on le voie :
// la CI échoue au-delà du budget. Pour le relever, c'est un choix assumé, écrit ici avec sa raison.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const BUDGET_GZIP_KB = 300 // V0.40 : 276 ko gzip mesurés après le découpage des écrans (index de 1 167 ko non compressé avant, 859 ko après)
const dir = 'dist/assets'
const entry = readdirSync(dir).find((f) => /^index-.*\.js$/.test(f))
if (!entry) { console.error('Pas de dist/assets/index-*.js : lance « npm run build » d’abord.'); process.exit(1) }
const raw = statSync(join(dir, entry)).size
const gz = gzipSync(readFileSync(join(dir, entry))).length
const kb = (n) => `${(n / 1024).toFixed(0)} ko`
console.log(`Démarrage : ${entry} ${kb(raw)} (${kb(gz)} gzip), budget ${BUDGET_GZIP_KB} ko gzip`)
if (gz > BUDGET_GZIP_KB * 1024) { console.error('Budget dépassé : découpe un écran ou une dépendance (import() à la demande).'); process.exit(1) }
