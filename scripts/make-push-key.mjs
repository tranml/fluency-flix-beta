// Makes the secret key for push notifications and saves it in .dev.vars.
// Run it once: node scripts/make-push-key.mjs
import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const FILE = '.dev.vars'
const old = existsSync(FILE) ? readFileSync(FILE, 'utf8') : ''

if (/^PUSH_KEY=/m.test(old)) {
    console.log(`You already have a PUSH_KEY in ${FILE}. Nothing changed.`)
} else {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    // x and y are the public half, d is the private half
    const { x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey)
    appendFileSync(FILE, `${old && !old.endsWith('\n') ? '\n' : ''}PUSH_KEY=${x}.${y}.${d}\n`)
    console.log(`Saved a new PUSH_KEY in ${FILE}.`)
}