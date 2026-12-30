# How to build: push notifications

Right now your friends only see a new message if they have the chat open. In this guide you will add notifications that arrive even when the page is closed:

```
┌──────────────────────────────┐
│ 🔔  @mai                     │
│     2 new messages           │
└──────────────────────────────┘
```

A click on it opens the chat with Mai.

This guide continues from [chat-unread.md](chat-unread.md). Finish that one first. You build everything on your computer, and it goes online only in the last step.

## The main idea

When the page is closed, your server has nobody to talk to. But the **browser company** can always reach its own browser. So your server gives the notification to them, and they pass it on:

```
Mai sends ──> your server ──> Google / Mozilla / Apple ──> Luan's browser
                                                                │
                                                          service worker
                                                                │
                                                       shows the notification
```

### New words

| Word | Meaning |
|---|---|
| **Push service** | The delivery company: Google for Chrome, Mozilla for Firefox, Apple for Safari. It's free, and you don't need an account |
| **Service worker** | A small script that the browser keeps. It can run when your page is closed |
| **Subscription** | The delivery address of one browser on one device. I call it a "device" in the code |
| **Push key** | A secret key. With it your server signs each notification, so nobody else can send notifications to your friends |

### When do we send one?

Nobody wants a notification for a message they're looking at. The bookmark from the last guide helps:

1. A message arrives. It goes to the open pages right away, as before.
2. The server waits **3 seconds**. If the person is reading the chat, their page moves the bookmark in that time.
3. The server looks at the bookmark. Still unread? Then it sends the notification.

If Mai sends three quick messages, Luan gets one notification that says "3 new messages", not three.

### What does it say?

Only "@mai" and "2 new messages", **never the message itself**, because notifications can appear on a locked phone. The text is also encrypted: Google, Mozilla and Apple deliver it, but can't read it.

### The files

| File | Change |
|---|---|
| `migrations/0004_chat_push.sql` | new: the table of devices |
| `scripts/make-push-key.mjs` | new: makes your push key |
| `cloudflare.config.ts` | tells Cloudflare about the key |
| `src/push.ts` | new: encrypts and sends |
| `src/chat.ts` | two new routes, and "send a notification" after each message |
| `public/push-worker.js` | new: the service worker |
| `public/chat.webmanifest`, `public/chat-icon.svg` | new: needed for iPhones |
| `chat/push-client.js` | new: turns notifications on and off in the browser |
| `chat/chat-client.js`, `chat/index.html`, `chat/chat.js` | the button |
| `home.js`, `watch/watch.js` | logging out also turns notifications off |
| `test/chat.test.ts` | new tests |

## Before you start

1. **Commit your work.**
2. Run `bun run test`. You should see **76 passed and 1 failed** (the missing transcript for `34-br-pr-blends-2`).
3. Stop `bun run dev` with Ctrl+C if it's running.

---

## Step 1: The table and the key

### 1a. The table

**Create** `migrations/0004_chat_push.sql`:

```sql
-- one row for each browser that wants notifications
CREATE TABLE push_devices (
    endpoint TEXT PRIMARY KEY, -- the address at Google, Mozilla or Apple
    user_id TEXT NOT NULL REFERENCES users (id),
    p256dh TEXT NOT NULL, -- two keys from the browser, to encrypt for it
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX push_devices_user ON push_devices (user_id, created_at);
```

One person can have several rows, for example a phone and a computer.

`endpoint` is the `PRIMARY KEY`, so one browser belongs to **one** person. If someone else signs in on the same browser, the row moves to them.

### 1b. The key

**Create** `scripts/make-push-key.mjs`:

```js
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
```

**In** `cloudflare.config.ts`, **find:**

```ts
      // MY_BUCKET: bindings.r2(),
```

**Replace with:**

```ts
      // the key for push notifications. It's a secret, so its value is in .dev.vars, not here
      PUSH_KEY: bindings.secret(),
      // MY_BUCKET: bindings.r2(),
```

**Run these one by one:**

```txt
bun run db:local
node scripts/make-push-key.mjs
git status --short
```

**Check:**

- You see `0004_chat_push.sql: created`. The other three say `already done`.
- You see `Saved a new PUSH_KEY in .dev.vars.`
- `git status` does **not** list `.dev.vars`. Git ignores it, so the key never goes to GitHub.

> **Keep the key secret, and don't lose it.** Don't send it to anyone or paste it into a chat, also not to an AI. Save a copy in your password manager. If you lose it, you can make a new one, but then every friend must turn notifications off and on again.

---

## Step 2: The server

### 2a. Encrypt and send

This is the hardest file in the whole project, because it follows the official rules for push encryption ([RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)). **You don't need to understand `encrypt`.** Read the other functions, and treat that one as a locked box.

**Create** `src/push.ts`:

```ts
import { env } from 'cloudflare:workers'
import { base64url, importJWK, SignJWT } from 'jose'

const MAX_DEVICES = 10 // for each person
const ONE_DAY = 24 * 60 * 60 // in seconds
const SITE = 'https://fluency-flix-beta.developedbyluan.workers.dev' // tells the push services who we are

// how long a person has to read a message before we send a notification
export const timing = { wait: 3000 }

type Device = { endpoint: string; p256dh: string; auth: string }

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
export async function notify(message: { id: number; chatId: number; senderId: string; sender: string }) {
    await new Promise((done) => setTimeout(done, timing.wait))

    // the devices of everyone whose bookmark is still before this message.
    // "= (SELECT MAX...": if the sender wrote again meanwhile, that newer message does the work
    const { results } = await env.DB.prepare(
        `SELECT d.endpoint, d.p256dh, d.auth,
       (SELECT COUNT(*) FROM (
         SELECT 1 FROM messages
         WHERE chat_id = m.chat_id AND id > m.last_read_id AND sender_id <> m.user_id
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
        results.map((device) =>
            send(device, {
                chatId: message.chatId,
                title: `@${message.sender}`,
                body: device.unread === 1 ? 'New message' : `${device.unread > 99 ? '99+' : device.unread} new messages`,
            }),
        ),
    )
    for (const result of sent) if (result.status === 'rejected') console.error('Push failed', result.reason)
}

async function send(device: Device, data: { chatId: number; title: string; body: string }) {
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
```

What to remember from this file:

- **`saveDevice`** accepts only addresses of the real push services. This check is important: your server sends requests to whatever address is saved here.
- **`notify`** waits, asks the database who still hasn't read the message, and sends.
- **`send`** deletes a device when the push service says it's gone. So the table cleans itself.

### 2b. Two routes

**In** `src/chat.ts`, **find:**

```ts
import { findPlaylist, findVideo } from './library'
```

**Replace with:**

```ts
import { findPlaylist, findVideo } from './library'
import { notify, publicKey, saveDevice } from './push'
```

**In** `src/chat.ts`, **find:**

```ts
// a ticket for opening the WebSocket: "<user ID>.<random part>"
```

**Replace with:**

```ts
// the browser needs our public key before it can turn notifications on
chat.get('/push', (c) => c.json({ key: publicKey() }))

// send my notifications to this browser too
chat.post('/push', async (c) => {
    const userId = c.get('userId')
    if (!(await findUser(userId))) return c.json({ error: 'Choose a username first' }, 403)

    const saved = await saveDevice(userId, await readBody(c.req.raw))
    return saved ? c.json({ ok: true }) : c.json({ error: "This browser's notifications are not supported" }, 400)
})

// a ticket for opening the WebSocket: "<user ID>.<random part>"
```

The public key isn't a secret. The browser gives it to the push service and says: "accept only notifications signed by the owner of this key".

### 2c. Send after each message

**In** `src/chat.ts`, **find:**

```ts
    waitUntil(deliver(message)) // continues after we answer, so sending feels fast
```

**Replace with:**

```ts
    waitUntil(deliver(message)) // continues after we answer, so sending feels fast
    waitUntil(notify(message).catch(console.error)) // waits 3 seconds, then sends notifications
```

Do people now wait 3 seconds when they send? No. `waitUntil` means "answer now, and finish this afterwards".

### 2d. Test it

The tests play the part of the browser *and* the push service: they catch each notification and open the encryption with the browser's keys.

**Add at the end of** `test/chat.test.ts`:

```ts

describe('push notifications', () => {
    const url = (name: string) => `https://fcm.googleapis.com/fcm/send/${name}`
    const text = (value: string) => new TextEncoder().encode(value)
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
    const oldFetch = globalThis.fetch
    const oldWait = timing.wait

    let chat: number
    let browser: CryptoKeyPair
    let keys: { p256dh: string; auth: string }
    let answer = 201 // what the push service says
    let pushes: { to: string; headers: Headers; body: Uint8Array<ArrayBuffer> }[] = []

    const send = async (user: string) =>
        (await call(user, `/chats/${chat}/messages`, message('Secret text'))).body.id as number
    const register = (user: string, name: string) => call(user, '/push', { endpoint: url(name), keys })

    // open a notification, the way a browser does it
    async function open({ body }: { body: Uint8Array<ArrayBuffer> }) {
        const derive = async (secret: BufferSource, salt: BufferSource, info: BufferSource, length: number) =>
            crypto.subtle.deriveBits(
                { name: 'HKDF', hash: 'SHA-256', salt, info },
                await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']),
                length * 8,
            )
        const salt = body.slice(0, 16)
        const server = body.slice(21, 86)
        const serverKey = await crypto.subtle.importKey('raw', server, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
        const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: serverKey } as any, browser.privateKey, 256)
        const info = new Uint8Array([...text('WebPush: info\0'), ...base64url.decode(keys.p256dh), ...server])
        const secret = await derive(shared, new Uint8Array(base64url.decode(keys.auth)), info, 32)
        const aes = await crypto.subtle.importKey(
            'raw', await derive(secret, salt, text('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['decrypt'],
        )
        const iv = await derive(secret, salt, text('Content-Encoding: nonce\0'), 12)
        const opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aes, body.slice(86))
        return JSON.parse(new TextDecoder().decode(opened.slice(0, -1)))
    }

    beforeAll(async () => {
        const pair = await generateKeyPair('ES256', { extractable: true })
        const { x, y, d } = await exportJWK(pair.privateKey)
        ;(env as any).PUSH_KEY = `${x}.${y}.${d}`

        browser = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair
        const raw = (await crypto.subtle.exportKey('raw', browser.publicKey)) as ArrayBuffer
        keys = {
            p256dh: base64url.encode(new Uint8Array(raw)),
            auth: base64url.encode(crypto.getRandomValues(new Uint8Array(16))),
        }

        // catch the notifications; everything else works as before
        vi.stubGlobal('fetch', async (to: any, init: any) => {
            if (!String(to).startsWith(url(''))) return oldFetch(to, init)
            pushes.push({ to: String(to), headers: new Headers(init.headers), body: init.body })
            return new Response(null, { status: answer })
        })
        timing.wait = 100

        for (const name of ['tom', 'uma']) await call(`id-${name}`, '/me', { username: name })
        chat = (await call('id-tom', '/dms', { username: 'uma' })).body.id
        await register('id-tom', 'tom-phone')
        await register('id-uma', 'uma-phone')
    })

    beforeEach(async () => {
        await wait(250) // let the notifications of the last test finish
        await call('id-uma', `/chats/${chat}/read`, { lastId: 999_999_999 })
        pushes = []
        answer = 201
    })

    afterAll(async () => {
        await wait(250)
        timing.wait = oldWait
        vi.stubGlobal('fetch', oldFetch)
    })

    it('tells the other person, but not the sender, and never shows the text', async () => {
        await send('id-tom')
        await wait(250)
        expect(pushes.map((push) => push.to)).toEqual([url('uma-phone')])
        expect(await open(pushes[0])).toEqual({ chatId: chat, title: '@tom', body: 'New message' })
    })

    it('is signed with our key', async () => {
        const { key: publicKey } = (await call('id-uma', '/push')).body
        await send('id-tom')
        await wait(250)
        const [, token, sentKey] = pushes[0].headers.get('Authorization')!.match(/^vapid t=(.+), k=(.+)$/)!
        expect(sentKey).toBe(publicKey)

        const raw = new Uint8Array(base64url.decode(publicKey))
        const verifyKey = await crypto.subtle.importKey('raw', raw, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify'])
        const { payload } = await jwtVerify(token, verifyKey, { audience: 'https://fcm.googleapis.com' })
        expect(payload.sub).toMatch(/^https:/)
    })

    it('sends one notification for several quick messages', async () => {
        await send('id-tom')
        await send('id-tom')
        await send('id-tom')
        await wait(300)
        const last = await open(pushes.at(-1)!)
        expect(last.body).toBe('3 new messages')
        expect(pushes.length).toBe(1)
    })

    it('stays quiet if the person reads the message in time', async () => {
        const id = await send('id-tom')
        await call('id-uma', `/chats/${chat}/read`, { lastId: id })
        await wait(250)
        expect(pushes).toEqual([])
    })

    it('forgets a device that is gone', async () => {
        await register('id-uma', 'uma-old-phone')
        answer = 410
        await send('id-tom')
        await wait(250)
        expect(pushes.length).toBe(2)
        pushes = []
        await send('id-tom')
        await wait(250)
        expect(pushes).toEqual([])
        await register('id-uma', 'uma-phone')
    })

    it('a browser belongs to the last person who signed in', async () => {
        await register('id-uma', 'shared')
        await register('id-tom', 'shared')
        await send('id-tom')
        await wait(250)
        expect(pushes.map((push) => push.to)).toEqual([url('uma-phone')])
    })

    it('keeps at most 10 devices for each person', async () => {
        for (let i = 0; i < 12; i++) await register('id-uma', `many-${i}`)
        await send('id-tom')
        await wait(250)
        expect(pushes.length).toBe(10)
    })

    it.each([
        'http://fcm.googleapis.com/a',
        'https://fcm.googleapis.com:8080/a',
        'https://example.com/a',
        'https://fcm.googleapis.com.example.com/a',
        'https://example.com/fcm.googleapis.com',
        'https://localhost/a',
        'not a url',
        5,
    ])('refuses the address %j', async (endpoint) => {
        expect((await call('id-uma', '/push', { endpoint, keys })).status).toBe(400)
    })

    it('accepts the push services of all big browsers', async () => {
        for (const host of ['updates.push.services.mozilla.com', 'web.push.apple.com', 'wns2-par02p.notify.windows.com'])
            expect((await call('id-tom', '/push', { endpoint: `https://${host}/a`, keys })).status).toBe(200)
    })

    it('refuses bad keys and people without a username', async () => {
        const bad = { p256dh: 'abc', auth: 'abc' }
        expect((await call('id-uma', '/push', { endpoint: url('x'), keys: bad })).status).toBe(400)
        expect((await register('id-new', 'x')).status).toBe(403)
    })
})
```

The tests use a few new tools, so change two lines at the top.

**In** `test/chat.test.ts`, **find:**

```ts
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
```

**Replace with:**

```ts
import { base64url, exportJWK, generateKeyPair, jwtVerify, SignJWT } from 'jose'
```

**In** `test/chat.test.ts`, **find:**

```ts
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import app from '../src/index'
```

**Replace with:**

```ts
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import app from '../src/index'
import { timing } from '../src/push'
```

**Run:**

```txt
bun run typecheck
bun run test
```

**Check:** you see **93 passed and 1 failed** (the same missing transcript).

---

## Step 3: The browser

### 3a. The service worker

Create a new folder `public` in your project, next to `chat` and `src`. Files in it go online exactly as they are, with the same name. The browser needs that: it must find the service worker at the same address every time.

**Create** `public/push-worker.js`:

```js
// The browser keeps this script and runs it when a notification arrives,
// also when our page is closed. It has no page, so there is no jQuery here.

self.addEventListener("push", (event) => {
    const { chatId, title, body } = event.data.json();
    event.waitUntil(
        self.registration.showNotification(title, {
            body,
            icon: "/chat-icon.svg",
            tag: `chat-${chatId}`, // a new one replaces the old one of the same chat
            renotify: true, // but still makes a sound
            data: { chatId },
        }),
    );
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    event.waitUntil(openChat(event.notification.data.chatId));
});

// use the chat page that is already open, or open a new one
async function openChat(chatId) {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const page = pages.find((page) => new URL(page.url).pathname === "/chat/");
    if (!page) return self.clients.openWindow(`/chat/?open=${chatId}`);
    page.postMessage({ openChat: chatId });
    return page.focus();
}
```

### 3b. The files for iPhones

On an iPhone or iPad, notifications work only when the site is on the **Home Screen**. These files tell the phone the name and the first page of your "app".

**Create** `public/chat.webmanifest`:

```json
{
    "id": "/chat/",
    "name": "Fluency Flix Chat",
    "short_name": "Chat",
    "start_url": "/chat/",
    "scope": "/",
    "display": "standalone",
    "background_color": "#030817",
    "theme_color": "#030817",
    "icons": [{ "src": "/chat-icon.svg", "sizes": "any", "type": "image/svg+xml" }]
}
```

**Create** `public/chat-icon.svg`:

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <rect width="512" height="512" fill="#086bff" />
    <path fill="#fff" d="M136 136h240a40 40 0 0 1 40 40v130a40 40 0 0 1-40 40H250l-82 66v-66h-32a40 40 0 0 1-40-40V176a40 40 0 0 1 40-40z" />
</svg>
```

**In** `chat/index.html`, **find:**

```html
    <title>Chat | FLUENCY FLIX BETA</title>
```

**Replace with:**

```html
    <title>Chat | FLUENCY FLIX BETA</title>
    <link rel="manifest" href="/chat.webmanifest" />
```

### 3c. Turn on, turn off

**Create** `chat/push-client.js`:

```js
// Notifications on this device. It never touches the HTML, so any page can use it.

export const canPush =
    "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

// iPhones and iPads can do it only from the Home Screen. (iPads say that they are a Mac)
export const needsHomeScreen =
    !canPush &&
    (/iPhone|iPad/.test(navigator.userAgent) ||
        (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

// this browser's subscription, or null if notifications are off
export async function findDevice() {
    if (!canPush) return null;
    const registration = await navigator.serviceWorker.getRegistration();
    return (await registration?.pushManager.getSubscription()) ?? null;
}

// asks the user; gives null if they say no
export async function turnOnPush(getKey) {
    // ask first: some browsers allow the question only directly after a click
    if ((await Notification.requestPermission()) !== "granted") return null;

    await navigator.serviceWorker.register("/push-worker.js");
    const { pushManager } = await navigator.serviceWorker.ready;
    await (await pushManager.getSubscription())?.unsubscribe(); // maybe it used an old key

    const { key } = await getKey();
    return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

// the server notices it the next time it sends something, and forgets this device
export async function turnOffPush() {
    await (await findDevice())?.unsubscribe();
}

// the user reads this chat, so its notification can go away
export async function closeNotification(chatId) {
    if (!canPush) return;
    const registration = await navigator.serviceWorker.getRegistration();
    const open = (await registration?.getNotifications({ tag: `chat-${chatId}` })) ?? [];
    open.forEach((notification) => notification.close());
}
```

`userVisibleOnly: true` is a promise to the browser: "every push shows something". Browsers don't allow secret pushes.

**In** `chat/chat-client.js`, **find:**

```js
    markRead: (chatId, lastId) => api(`/chats/${chatId}/read`, { lastId }),
```

**Replace with:**

```js
    markRead: (chatId, lastId) => api(`/chats/${chatId}/read`, { lastId }),
    pushKey: () => api("/push"),
    savePushDevice: (device) => api("/push", device),
```

### 3d. The button

**In** `chat/index.html`, **find:**

```html
        <span id="connection"></span>
```

**Replace with:**

```html
        <button type="button" id="push" hidden></button>
        <span id="connection"></span>
```

**In** `chat/chat.js`, **find:**

```js
import { createChatClient, errorText } from "/chat/chat-client.js";
```

**Replace with:**

```js
import { createChatClient, errorText } from "/chat/chat-client.js";
import {
    canPush,
    closeNotification,
    findDevice,
    needsHomeScreen,
    turnOffPush,
    turnOnPush,
} from "/chat/push-client.js";
```

**In** `chat/chat.js`, **find:**

```js
/* ---------- blocking ---------- */
```

**Replace with:**

```js
/* ---------- notifications ---------- */

let isPushOn = false;

function showPushButton(isOn) {
    isPushOn = isOn;
    $("#push")
        .prop("hidden", !canPush && !needsHomeScreen)
        .text(isOn ? "🔕 Turn off notifications" : "🔔 Turn on notifications");
}

// runs each time the page opens
async function checkPush() {
    const device = await findDevice();
    showPushButton(!!device);
    // tell the server again: the address can change, or another person signed in here
    if (device) await client.savePushDevice(device.toJSON());
}

$("#push").on("click", async () => {
    if (needsHomeScreen)
        return $("#status").text(
            "On an iPhone or iPad: tap Share, then Add to Home Screen. Open Chat from there and press this button again.",
        );

    $("#push").prop("disabled", true);
    try {
        if (isPushOn) {
            await turnOffPush();
            showPushButton(false);
            $("#status").text(`You are @${me.username}`);
        } else {
            const device = await turnOnPush(client.pushKey);
            if (!device)
                return $("#status").text("Notifications are blocked. Allow them for this site in your browser's settings.");
            await client.savePushDevice(device.toJSON());
            showPushButton(true);
            $("#status").text("Notifications are on for this device.");
        }
    } catch (error) {
        showError(error);
    } finally {
        $("#push").prop("disabled", false);
    }
});

async function openChatById(id) {
    const chat = (await client.chats()).find((chat) => chat.id === id);
    if (chat) await openChat(chat);
}

// a click on a notification opened this page: /chat/?open=5
async function openFromLink() {
    const id = Number(new URLSearchParams(location.search).get("open"));
    if (!id) return;
    history.replaceState(null, "", "/chat/"); // so a reload doesn't open it again
    await openChatById(id);
}

// a click on a notification while this page was already open
navigator.serviceWorker?.addEventListener("message", ({ data }) => {
    if (data.openChat && me?.username) openChatById(data.openChat).catch(showError);
});

/* ---------- blocking ---------- */
```

**In** `chat/chat.js`, **find:**

```js
    client.connect();
    await loadChats();
}
```

**Replace with:**

```js
    client.connect();
    checkPush().catch(console.error);
    await loadChats();
    await openFromLink();
}
```

**In** `chat/chat.js`, **find:**

```js
    readUpTo = lastId;
```

**Replace with:**

```js
    readUpTo = lastId;
    closeNotification(current.id).catch(console.error);
```

### 3e. Log out

If Luan logs out on a shared computer, Luan's notifications must stop there too.

**In** `home.js`, **find:**

```js
import { auth } from "/firebase.js";
```

**Replace with:**

```js
import { auth } from "/firebase.js";
import { turnOffPush } from "/chat/push-client.js";
```

**In** `home.js`, **find:**

```js
$("#log-out").on("click", () => signOut(auth));
```

**Replace with:**

```js
$("#log-out").on("click", async () => {
  await turnOffPush().catch(console.error); // no more chat notifications on this device
  signOut(auth);
});
```

**In** `watch/watch.js`, **find:**

```js
import { auth } from "/firebase.js";
```

**Replace with:**

```js
import { auth } from "/firebase.js";
import { turnOffPush } from "/chat/push-client.js";
```

**In** `watch/watch.js`, **find:**

```js
$("#log-out").on("click", () => signOut(auth));
```

**Replace with:**

```js
$("#log-out").on("click", async () => {
  await turnOffPush().catch(console.error); // no more chat notifications on this device
  signOut(auth);
});
```

---

## Step 4: The final check

Start `bun run dev`. Use Chrome, Edge or Firefox, with Luan in a normal window. Mai needs a **different browser** or a private window. (Notifications usually don't work *inside* a private window, so test them on Luan's side.)

- [ ] Luan presses **🔔 Turn on notifications** and allows it. The button changes to **🔕 Turn off notifications**.
- [ ] Luan closes the chat tab, but keeps the browser open. Mai sends a message. After about 3 seconds, a notification says "@mai" and "New message".
- [ ] Luan clicks it. The chat with Mai opens.
- [ ] Luan keeps that chat open and in front. Mai sends a message. **No** notification appears.
- [ ] Luan goes to another tab. Mai sends three quick messages. **One** notification says "3 new messages".
- [ ] Luan goes back to the chat tab. The notification disappears.
- [ ] Luan presses **🔕 Turn off notifications**. Mai sends a message. Nothing appears.
- [ ] Luan turns them on again, and logs out on the homepage. Mai sends a message. Nothing appears.

**Nothing appears at all?** Look at "Common problems" below. Very often it's the computer's own "Do not disturb" setting.

This is a good moment to commit.

---

## Step 5: Put it online

As last time, **the database goes first, then the app**. There is one new thing: the online app needs your secret key too. `--secrets-file .dev.vars` sends it together with the app. Cloudflare keeps it encrypted.

**Run these one by one, and stop if one fails:**

```txt
bunx cf d1 migrations list 87b10016-ca2d-4cdf-bff9-da80564e334d
bunx cf d1 migrations apply 87b10016-ca2d-4cdf-bff9-da80564e334d
bunx cf deploy --dry-run --secrets-file .dev.vars
bunx cf deploy --secrets-file .dev.vars
```

**Check:**

1. The first command lists only `0004_chat_push.sql`.
2. `bunx cf workers secrets list --worker fluency-flix-beta` shows the name `PUSH_KEY`. It never shows the value.
3. Open your online chat, turn notifications on, and close the tab. Ask a friend to write to you. A notification appears.

You need `--secrets-file` only this once. After that, `bun run deploy` works as before, because Cloudflare remembers the secret.

### Tell your friends

> The chat has notifications now. Reload the page and press **🔔 Turn on notifications**. On an iPhone or iPad: open the chat in Safari, tap **Share**, then **Add to Home Screen**. Open it from there, sign in again, and press the button. They only say who wrote to you, not what.

---

## Common problems

| Problem | Fix |
|---|---|
| The button says "Something went wrong" | Is there a `PUSH_KEY=` line in `.dev.vars`? Run `node scripts/make-push-key.mjs`, and restart `bun run dev`. Online, use `--secrets-file` as in Step 5 |
| It still says "Something went wrong", in Brave | Brave turns push off. Open `brave://settings/privacy` and turn on "Use Google services for push messaging" |
| The button is on, but nothing appears | Check "Do not disturb", and your system's notification settings for the browser. Also check that the chat isn't open in front somewhere: then it's already read |
| "Notifications are blocked" | Click the icon next to the address, and allow notifications for this site |
| It worked, but stopped after you made a new key | Every device must turn notifications off and on again |
| The terminal says `Push service said 403` | The key doesn't match. Turn notifications off and on again |
| `no such table: push_devices` | You skipped `bun run db:local` in Step 1. Online, you skipped `migrations apply` in Step 5 |
| Nothing arrives when the whole browser is closed | On a computer, the browser must be running, but no window needs to be open. Phones don't have this problem |

## Good to know

- **Each device is separate.** Turn it on for the phone *and* the computer if you want both.
- **Blocked people** can't send messages, so they can't cause notifications.
- **What do the push services see?** That your site sent something to a device, and when. Not who wrote it, or what.
- **The phone was off?** The notification waits for one day. Several from the same chat become one.

## Where to change things later

| To change | Look at |
|---|---|
| The waiting time | `timing` in `src/push.ts` |
| The words | `body:` in `notify` in `src/push.ts` |
| How it looks | `showNotification` in `public/push-worker.js`. Your friends get a new version by itself when they open the site |
| "Mute this chat" | a `muted` column in `members`, and one more condition in the `WHERE` of `notify` |
| Group chats | `notify` already tells everyone in the chat except the sender. Put the group's name in `title` |
