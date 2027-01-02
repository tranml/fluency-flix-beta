import { env } from 'cloudflare:workers'
import { base64url, importJWK, SignJWT } from 'jose'

const MAX_DEVICES = 10 // for each person
const ONE_DAY = 24 * 60 * 60 // in seconds
const SITE = 'https://fluency-flix-beta.developedbyluan.workers.dev' // tells the push services who we are

// how long a person has to read a message before we send a notification
export const timing = { wait: 3000 }

type Device = { endpoint: string; p256dh: string; auth: string }

// what the service worker gets
type Push = { chatId: number; topic: string; url: string; title: string; body: string }

/* ---------- the key ---------- */

// PUSH_KEY is "x.y.d": x and y are public, d is private
function readKey() {
    const [x, y, d] = env.PUSH_KEY.split('.')
    return { kty: 'EC', crv: 'P-256', x, y, d }
}

// the public half, in the form that browsers want
export function publicKey() {
    const { x, y } = readKey()
    return base64url.encode(join(new Uint8Array([4]), base64url.decode(x), base64url.decode(y)))
}

/* ---------- devices ---------- */

// Our server sends requests to these addresses, so accept only the real push services.
// Otherwise someone could make our server call any website.
const PUSH_SERVICES = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)+(push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com))$/

function isPushService(endpoint: unknown): endpoint is string {
    if (typeof endpoint !== 'string' || endpoint.length > 2000 || !URL.canParse(endpoint)) return false
    const url = new URL(endpoint)
    return url.protocol === 'https:' && url.port === '' && PUSH_SERVICES.test(url.hostname)
}

const hasLength = (value: unknown, length: number) => {
    try {
        return typeof value === 'string' && base64url.decode(value).length === length
    } catch {
        return false
    }
}

// save a browser's subscription; false means that it's not a real one
export async function saveDevice(userId: string, body: any) {
    const { p256dh, auth } = body?.keys ?? {}
    if (!isPushService(body?.endpoint) || !hasLength(p256dh, 65) || !hasLength(auth, 16)) return false

    await env.DB.batch([
        env.DB.prepare(
            `INSERT INTO push_devices (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET
       user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = excluded.created_at`,
        ).bind(body.endpoint, userId, p256dh, auth, Date.now()),
        // keep only the newest ones
        env.DB.prepare(
            `DELETE FROM push_devices WHERE user_id = ? AND endpoint NOT IN (
       SELECT endpoint FROM push_devices WHERE user_id = ? ORDER BY created_at DESC LIMIT ?)`,
        ).bind(userId, userId, MAX_DEVICES),
    ])
    return true
}

/* ---------- notifications ---------- */

// tell the people in this chat about a new message, if they don't read it soon
export async function notify(message: {
    id: number
    chatId: number
    chatTitle: string | null // the group's name, or null in a DM
    senderId: string
    sender: string
    topic: string
    url: string // the page that a click opens
}) {
    await new Promise((done) => setTimeout(done, timing.wait))

    // the devices of everyone whose bookmark is still before this message.
    // "= (SELECT MAX...": if the sender wrote again meanwhile, that newer message does the work
    const { results } = await env.DB.prepare(
        `SELECT d.endpoint, d.p256dh, d.auth,
       (SELECT COUNT(*) FROM (
         SELECT 1 FROM messages
           WHERE chat_id = m.chat_id AND id > m.last_read_id AND sender_id <> m.user_id
           AND deleted_at IS NULL
         LIMIT 100
       )) AS unread
     FROM members AS m
     JOIN push_devices AS d ON d.user_id = m.user_id
     WHERE m.chat_id = ? AND m.user_id <> ? AND m.last_read_id < ?
       AND ? = (SELECT MAX(id) FROM messages WHERE chat_id = ? AND sender_id = ?)`,
    )
        .bind(message.chatId, message.senderId, message.id, message.id, message.chatId, message.senderId)
        .all<Device & { unread: number }>()

    // allSettled: if one device fails, the others still get theirs
    const sent = await Promise.allSettled(
        // unread is 0 if everything new was deleted meanwhile
        results.filter((device) => device.unread > 0).map((device) =>
            send(device, {
                chatId: message.chatId,
                topic: message.topic,
                url: message.url,
                title: message.chatTitle ? `👥 ${message.chatTitle}` : `@${message.sender}`,
                body:
                    device.unread > 1
                        ? `${device.unread > 99 ? '99+' : device.unread} new messages`
                        : message.chatTitle
                            ? `New message from @${message.sender}`
                            : 'New message',
            }),
        ),
    )
    for (const result of sent) if (result.status === 'rejected') console.error('Push failed', result.reason)
}

async function send(device: Device, data: Push) {
    const response = await fetch(device.endpoint, {
        method: 'POST',
        redirect: 'manual', // never follow the push service to another address
        headers: {
            Authorization: await signature(device.endpoint),
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            TTL: String(ONE_DAY), // is the phone off? keep trying for one day
            Urgency: 'high', // wake the phone up
            Topic: `chat-${data.chatId}`, // a newer one replaces an older one that is still waiting
        },
        body: await encrypt(device, JSON.stringify(data)),
    })

    // 404 or 410: this person turned notifications off, or removed the browser
    if (response.status === 404 || response.status === 410)
        await env.DB.prepare('DELETE FROM push_devices WHERE endpoint = ?').bind(device.endpoint).run()
    else if (!response.ok) console.error('Push service said', response.status, await response.text())
}

// proves to the push service that this notification comes from us
async function signature(endpoint: string) {
    const token = await new SignJWT({})
        .setProtectedHeader({ alg: 'ES256', typ: 'JWT' })
        .setAudience(new URL(endpoint).origin)
        .setSubject(SITE)
        .setExpirationTime('12h')
        .sign(await importJWK(readKey(), 'ES256'))
    return `vapid t=${token}, k=${publicKey()}`
}

/* ---------- the locked box: encryption (RFC 8291) ---------- */

const bytes = (text: string) => new TextEncoder().encode(text)

function join(...parts: Uint8Array[]) {
    const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
    let place = 0
    for (const part of parts) {
        all.set(part, place)
        place += part.length
    }
    return all
}

// makes a new key out of an old one
async function derive(secret: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number) {
    const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits'])
    return new Uint8Array(
        await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8),
    )
}

// only the browser that owns this device can open the result
async function encrypt(device: Device, text: string) {
    const curve = { name: 'ECDH', namedCurve: 'P-256' }
    const theirPublic = base64url.decode(device.p256dh)
    const theirKey = await crypto.subtle.importKey('raw', theirPublic, curve, false, [])

    // a new pair of keys for every notification
    const ours = (await crypto.subtle.generateKey(curve, true, ['deriveBits'])) as CryptoKeyPair
    const ourPublic = new Uint8Array((await crypto.subtle.exportKey('raw', ours.publicKey)) as ArrayBuffer)
    const shared = new Uint8Array(
        await crypto.subtle.deriveBits({ name: 'ECDH', public: theirKey } as any, ours.privateKey, 256),
    )

    const info = join(bytes('WebPush: info\0'), theirPublic, ourPublic)
    const secret = await derive(shared, base64url.decode(device.auth), info, 32)
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const key = await derive(secret, salt, bytes('Content-Encoding: aes128gcm\0'), 16)
    const nonce = await derive(secret, salt, bytes('Content-Encoding: nonce\0'), 12)

    const aes = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt'])
    const locked = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: nonce },
        aes,
        join(bytes(text), new Uint8Array([2])), // 2 means "this is the last part"
    )

    // the header: salt, part size (4096), key length (65), our public key
    return join(salt, new Uint8Array([0, 0, 16, 0, 65]), ourPublic, new Uint8Array(locked))
}