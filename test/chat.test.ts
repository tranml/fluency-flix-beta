import { env } from 'cloudflare:workers'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import app from '../src/index'
import { delivered } from './cloudflare-workers'

// the text of every migration file
const migrations: Record<string, string> = (import.meta as any).glob('../migrations/*.sql', {
    query: '?raw',
    import: 'default',
    eager: true,
})

// a real D1 database, but only in memory: each run starts empty
const simulator = new Miniflare({
    workers: [
        {
            config: {
                name: 'test',
                compatibilityDate: '2026-12-17',
                env: { DB: { type: 'd1' } },
                manifest: {
                    mainModule: 'empty.js',
                    modules: { 'empty.js': { type: 'esm', contents: 'export default {}' } },
                },
            },
        },
    ],
})

let key: CryptoKey

// call the API as a user; with data it's a POST, without it's a GET
async function call(user: string, path: string, data?: unknown) {
    const token = await new SignJWT({})
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
        .setIssuer('https://securetoken.google.com/test-project')
        .setAudience('test-project')
        .setSubject(user)
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(key)

    const res = await app.request(`/api/chat${path}`, {
        method: data ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${token}` },
        body: data ? JSON.stringify(data) : undefined,
    })
    const body: any = await res.json()
    return { status: res.status, body }
}

let lastId = 0
const message = (text: string, more = {}) => ({
    text,
    clientId: `client-id-${++lastId}`,
    source: { page: 'chat' },
    ...more,
})

const LESSON = { page: 'watch', playlist: 'unit-34', video: '34-br-pr-blends-1', time: 63.9 }
const TOPIC = 'watch:34-br-pr-blends-1'

let dm: number // the chat of luan and mai

// pretend that a minute passed: make every message one minute older
const waitAMinute = () =>
    (env as any).DB.prepare('UPDATE messages SET created_at = created_at - 60000').run()

beforeAll(async () => {
    const pair = await generateKeyPair('RS256')
    key = pair.privateKey
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' }
    vi.stubGlobal('fetch', async () => Response.json({ keys: [jwk] }))

    const db: any = await simulator.getD1Database('DB')
    for (const path of Object.keys(migrations).sort()) {
        const statements = migrations[path].replace(/--.*$/gm, '').split(';').filter((sql) => sql.trim())
        await db.batch(statements.map((sql) => db.prepare(sql)))
    }
    ; (env as any).DB = db

    for (const name of ['luan', 'mai', 'john']) await call(`id-${name}`, '/me', { username: name })
    dm = (await call('id-luan', '/dms', { username: 'mai' })).body.id
})

afterAll(async () => {
    vi.unstubAllGlobals()
    await simulator.dispose()
})

describe('login', () => {
    it.each(['/me', '/chats', '/chats/1/messages'])('%s needs a signed-in user', async (path) => {
        expect((await app.request(`/api/chat${path}`)).status).toBe(401)
    })

    it('/chat-ws refuses a normal request', async () => {
        expect((await app.request('/chat-ws?user=id-luan')).status).toBe(426)
    })
})

describe('usernames', () => {
    it('is empty for a new user', async () => {
        expect((await call('id-new', '/me')).body).toEqual({ id: 'id-new', username: null })
    })

    it('refuses a taken username, also with other capital letters', async () => {
        expect((await call('id-new', '/me', { username: '@LUAN' })).status).toBe(409)
    })

    it.each(['ab', 'has space', 'a'.repeat(21), '', 5])('refuses %j', async (username) => {
        expect((await call('id-new', '/me', { username })).status).toBe(400)
    })

    it('cannot be changed', async () => {
        expect((await call('id-luan', '/me', { username: 'other' })).status).toBe(409)
    })
})

describe('DMs', () => {
    it('two people always share one chat', async () => {
        expect((await call('id-luan', '/dms', { username: '@Mai' })).body).toEqual({ id: dm, title: 'mai' })
        expect((await call('id-mai', '/dms', { username: 'luan' })).body).toEqual({ id: dm, title: 'luan' })
    })

    it('refuses unknown people, yourself, and users without a username', async () => {
        expect((await call('id-luan', '/dms', { username: 'nobody' })).status).toBe(404)
        expect((await call('id-luan', '/dms', { username: 'luan' })).status).toBe(400)
        expect((await call('id-new', '/dms', { username: 'luan' })).status).toBe(403)
    })
})

describe('messages', () => {
    it('saves a message and tells both people', async () => {
        delivered.length = 0
        const sent = await call('id-luan', `/chats/${dm}/messages`, message('  Hello  '))
        expect(sent.status).toBe(201)
        expect(sent.body).toMatchObject({ text: 'Hello', sender: 'luan', topic: 'chat', sourceTitle: 'Chat' })

        const { body } = await call('id-mai', `/chats/${dm}/messages`)
        expect(body.messages).toContainEqual(sent.body)
        expect((await call('id-mai', '/chats')).body).toEqual([
            { id: dm, title: 'luan', lastText: 'Hello', unread: 1 },
        ])

        await vi.waitFor(() => expect(delivered.map((d) => d.to).sort()).toEqual(['id-luan', 'id-mai']))
        expect(delivered[0].message).toEqual(sent.body)
    })

    it('is private: other users can not read or write', async () => {
        expect((await call('id-john', `/chats/${dm}/messages`)).status).toBe(404)
        expect((await call('id-john', `/chats/${dm}/messages`, message('Hi'))).status).toBe(404)
        expect((await call('id-john', '/chats')).body).toEqual([])
    })

    it('saves a retry only once', async () => {
        const same = message('Only once')
        const first = await call('id-luan', `/chats/${dm}/messages`, same)
        const second = await call('id-luan', `/chats/${dm}/messages`, same)
        expect(second.body.id).toBe(first.body.id)
    })

    it('refuses empty and very long messages', async () => {
        expect((await call('id-luan', `/chats/${dm}/messages`, message('   '))).status).toBe(400)
        expect((await call('id-luan', `/chats/${dm}/messages`, message('a'.repeat(4001)))).status).toBe(400)
    })

    it('loads older and newer pages', async () => {
        const chat = (await call('id-john', '/dms', { username: 'mai' })).body.id
        const ids: number[] = []
        for (let i = 0; i < 55; i++) {
            if (i % 25 === 0) await waitAMinute() // stay under the rate limit
            ids.push((await call('id-john', `/chats/${chat}/messages`, message(`Number ${i}`))).body.id)
        }

        const get = async (query = '') => (await call('id-mai', `/chats/${chat}/messages${query}`)).body
        const idsOf = (page: any) => page.messages.map((m: any) => m.id)

        const newest = await get()
        expect(idsOf(newest)).toEqual(ids.slice(5))
        expect(newest.hasMore).toBe(true)

        const older = await get(`?before=${ids[5]}`)
        expect(idsOf(older)).toEqual(ids.slice(0, 5))
        expect(older.hasMore).toBe(false)

        expect(idsOf(await get(`?after=${ids[52]}`))).toEqual(ids.slice(53))
        expect((await call('id-mai', `/chats/${chat}/messages?after=abc`)).status).toBe(400)
    })
})

describe('source, topic and replies', () => {
    it('remembers the lesson and the time', async () => {
        const { body } = await call('id-mai', `/chats/${dm}/messages`, message('What?', { source: LESSON }))
        expect(body).toMatchObject({
            source: 'watch',
            playlist: 'unit-34',
            video: '34-br-pr-blends-1',
            time: 63,
            topic: TOPIC,
            sourceTitle: '34. Br and Pr Blends part 1/5',
        })
    })

    it('knows the homepage', async () => {
        const { body } = await call('id-mai', `/chats/${dm}/messages`, message('Hi', { source: { page: 'home' } }))
        expect(body).toMatchObject({ source: 'home', topic: 'home', sourceTitle: 'Homepage' })
    })

    it.each([
        undefined,
        { page: 'other' },
        { ...LESSON, video: 'nope' },
        { ...LESSON, playlist: 'nope' },
    ])('refuses the source %j', async (source) => {
        expect((await call('id-mai', `/chats/${dm}/messages`, message('Hi', { source }))).status).toBe(400)
    })

    it('a reply keeps the topic of the question, and the filter finds both', async () => {
        const send = (user: string, more: object) =>
            call(user, `/chats/${dm}/messages`, message('Text', more)).then((res) => res.body)
        const question = await send('id-mai', { source: LESSON })
        const answer = await send('id-luan', { replyToId: question.id })
        const thanks = await send('id-mai', { replyToId: answer.id })
        const unrelated = await send('id-luan', {})

        expect(answer).toMatchObject({ source: 'chat', topic: TOPIC, replyText: 'Text', replySender: 'mai' })

        const { body } = await call('id-luan', `/chats/${dm}/messages?topic=${TOPIC}`)
        const ids = body.messages.map((m: any) => m.id)
        expect(ids).toEqual(expect.arrayContaining([question.id, answer.id, thanks.id]))
        expect(ids).not.toContain(unrelated.id)
    })

    it('refuses a reply to a message in another chat', async () => {
        const other = (await call('id-luan', '/dms', { username: 'john' })).body.id
        const secret = (await call('id-luan', `/chats/${other}/messages`, message('Secret'))).body
        const res = await call('id-mai', `/chats/${dm}/messages`, message('Hi', { replyToId: secret.id }))
        expect(res.status).toBe(400)
    })
})

describe('rate limits', () => {
    it('allows 30 messages per minute, even when they arrive together', async () => {
        await call('id-fast', '/me', { username: 'fast' })
        const chat = (await call('id-fast', '/dms', { username: 'mai' })).body.id
        const send = (data: object) => call('id-fast', `/chats/${chat}/messages`, data)

        const all = Array.from({ length: 35 }, (_, i) => message(`Number ${i}`))
        const answers = await Promise.all(all.map(send))
        expect(answers.filter((a) => a.status === 201)).toHaveLength(30)
        expect(answers.filter((a) => a.status === 429)).toHaveLength(5)

        // a retry of a saved message still works, because it saves nothing new
        const saved = answers.findIndex((a) => a.status === 201)
        const retry = await send(all[saved])
        expect(retry.status).toBe(201)
        expect(retry.body.id).toBe(answers[saved].body.id)

        // a minute later, sending works again
        await waitAMinute()
        expect((await send(message('Slow again'))).status).toBe(201)
    })

    it('limits only the person who sends too much', async () => {
        const chat = (await call('id-fast', '/dms', { username: 'mai' })).body.id
        await waitAMinute()
        for (let i = 0; i < 30; i++) await call('id-fast', `/chats/${chat}/messages`, message('Hi'))
        expect((await call('id-fast', `/chats/${chat}/messages`, message('Hi'))).status).toBe(429)
        expect((await call('id-mai', `/chats/${chat}/messages`, message('Slow down'))).status).toBe(201)
    })

    it('allows 20 new chats per day, and old chats still open', async () => {
        await call('id-busy', '/me', { username: 'busy' })
        for (let i = 0; i < 21; i++) await call(`id-friend${i}`, '/me', { username: `friend${i}` })

        for (let i = 0; i < 20; i++)
            expect((await call('id-busy', '/dms', { username: `friend${i}` })).status).toBe(200)
        expect((await call('id-busy', '/dms', { username: 'friend20' })).status).toBe(429)
        expect((await call('id-busy', '/dms', { username: 'friend0' })).status).toBe(200)

        // friend20 can still start the chat
        expect((await call('id-friend20', '/dms', { username: 'busy' })).status).toBe(200)
    })
})

describe('blocking', () => {
    let chat: number
    const block = (user: string, blocked: unknown) => call(user, `/chats/${chat}/block`, { blocked })
    const send = (user: string) => call(user, `/chats/${chat}/messages`, message('Hi'))
    const open = (user: string) => call(user, `/chats/${chat}/messages`)

    beforeAll(async () => {
        for (const name of ['anna', 'bob']) await call(`id-${name}`, '/me', { username: name })
        chat = (await call('id-anna', '/dms', { username: 'bob' })).body.id
        await send('id-bob')
    })

    it('stops messages in both directions', async () => {
        expect((await block('id-anna', true)).body).toEqual({ blocked: true })
        expect((await block('id-anna', true)).status).toBe(200) // twice is fine

        delivered.length = 0
        expect((await send('id-bob')).status).toBe(403)
        expect((await send('id-anna')).status).toBe(403)
        expect(delivered).toEqual([])
    })

    it('keeps old messages, and only the blocker sees the block', async () => {
        const anna = (await open('id-anna')).body
        const bob = (await open('id-bob')).body
        expect(anna.blocked).toBe(true)
        expect(bob.blocked).toBe(false)
        expect(anna.messages).toHaveLength(1)
        expect(bob.messages).toHaveLength(1)
    })

    it('only the blocker can unblock', async () => {
        await block('id-bob', false)
        expect((await send('id-bob')).status).toBe(403)

        await block('id-anna', false)
        expect((await send('id-bob')).status).toBe(201)
        expect((await send('id-anna')).status).toBe(201)
    })

    it('stays blocked until both people unblock', async () => {
        await block('id-anna', true)
        await block('id-bob', true)
        await block('id-anna', false)
        expect((await send('id-anna')).status).toBe(403)
        await block('id-bob', false)
        expect((await send('id-anna')).status).toBe(201)
    })

    it('does not touch other chats', async () => {
        await block('id-anna', true)
        const other = (await call('id-bob', '/dms', { username: 'mai' })).body.id
        expect((await call('id-bob', `/chats/${other}/messages`, message('Hi'))).status).toBe(201)
        await block('id-anna', false)
    })

    it('refuses strangers and bad data', async () => {
        expect((await block('id-john', true)).status).toBe(404)
        expect((await block('id-anna', 'yes')).status).toBe(400)
    })
})

describe('unread counts', () => {
    let chat: number
    const send = async (user: string) =>
        (await call(user, `/chats/${chat}/messages`, message('Hi'))).body.id as number
    const read = (user: string, lastId: unknown) => call(user, `/chats/${chat}/read`, { lastId })
    const unread = async (user: string) =>
        (await call(user, '/chats')).body.find((c: any) => c.id === chat).unread

    beforeAll(async () => {
        for (const name of ['rita', 'sam']) await call(`id-${name}`, '/me', { username: name })
        chat = (await call('id-rita', '/dms', { username: 'sam' })).body.id
    })

    it('counts only messages from the other person', async () => {
        expect(await unread('id-sam')).toBe(0)
        await send('id-rita')
        await send('id-rita')
        expect(await unread('id-sam')).toBe(2)
        expect(await unread('id-rita')).toBe(0)
    })

    it('loading messages does not mark them as read', async () => {
        await call('id-sam', `/chats/${chat}/messages`)
        expect(await unread('id-sam')).toBe(2)
    })

    it('reads up to a message, and never goes back', async () => {
        const third = await send('id-rita')
        await send('id-rita')
        await read('id-sam', third)
        expect(await unread('id-sam')).toBe(1)
        await read('id-sam', third - 1)
        expect(await unread('id-sam')).toBe(1)
    })

    it('a number that is too big does not hide future messages', async () => {
        await read('id-sam', 999_999_999)
        expect(await unread('id-sam')).toBe(0)
        await send('id-rita')
        expect(await unread('id-sam')).toBe(1)
    })

    it('refuses strangers and bad data', async () => {
        expect((await read('id-john', 1)).status).toBe(404)
        expect((await read('id-sam', 'all')).status).toBe(400)
    })
})