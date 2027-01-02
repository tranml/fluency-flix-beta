import { env } from 'cloudflare:workers'
import { base64url, exportJWK, generateKeyPair, jwtVerify, SignJWT } from 'jose'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import app from '../src/index'
import { timing } from '../src/push'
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
            { id: dm, kind: 'dm', title: 'luan', lastText: 'Hello', lastSender: 'luan', unread: 1 },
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

    it('with a filter, stops before the first unread message that is hidden', async () => {
        const sendFrom = async (page: object) =>
            (await call('id-rita', `/chats/${chat}/messages`, message('Hi', { source: page }))).body.id as number
        const readTopic = (lastId: number, topic: string) => call('id-sam', `/chats/${chat}/read`, { lastId, topic })
        await read('id-sam', 999_999_999)

        const first = await sendFrom(LESSON)
        await readTopic(first, TOPIC)
        expect(await unread('id-sam')).toBe(0) // nothing was hidden

        await sendFrom(LESSON)
        await sendFrom({ page: 'chat' }) // hidden
        const last = await sendFrom(LESSON)
        await readTopic(last, TOPIC)
        expect(await unread('id-sam')).toBe(2) // the hidden one, and the one after it

        await read('id-sam', last)
        expect(await unread('id-sam')).toBe(0)
    })

    it('refuses strangers and bad data', async () => {
        expect((await read('id-john', 1)).status).toBe(404)
        expect((await read('id-sam', 'all')).status).toBe(400)
    })
})

describe('edit and delete', () => {
    let chat: number
    let question: number // from Kim, in a lesson

    const send = async (user: string, text: string, more = {}) =>
        (await call(user, `/chats/${chat}/messages`, message(text, more))).body.id as number
    const edit = (user: string, id: number, data: unknown) =>
        call(user, `/chats/${chat}/messages/${id}/edit`, data)
    const remove = (user: string, id: number) => call(user, `/chats/${chat}/messages/${id}/delete`, {})
    const load = async (query = '') => (await call('id-kim', `/chats/${chat}/messages${query}`)).body.messages
    const listed = async () => (await call('id-kim', '/chats')).body[0]

    beforeAll(async () => {
        for (const name of ['kim', 'leo']) await call(`id-${name}`, '/me', { username: name })
        chat = (await call('id-kim', '/dms', { username: 'leo' })).body.id
        question = await send('id-kim', 'What does she say?', { source: LESSON })
    })

    it('changes the text for both people', async () => {
        const id = await send('id-leo', 'Helo')
        delivered.length = 0
        const { status, body } = await edit('id-leo', id, { text: ' Hello ', replyToId: null })
        expect(status).toBe(200)
        expect(body).toMatchObject({ id, text: 'Hello', topic: 'chat', deletedAt: null })
        expect(body.editedAt).toBeGreaterThan(0)
        await vi.waitFor(() => {
            const changes = delivered.filter((delivery) => delivery.message.editedAt)
            expect(changes.map(({ to }) => to).sort()).toEqual(['id-kim', 'id-leo'])
            expect(changes[0].message).toEqual(body)
        })
    })

    it('each new version has a higher number', async () => {
        const id = await send('id-leo', 'one')
        const second = (await edit('id-leo', id, { text: 'two' })).body.editedAt
        expect((await edit('id-leo', id, { text: 'three' })).body.editedAt).toBeGreaterThan(second)
    })

    it('fixes a forgotten reply, and can undo it', async () => {
        const id = await send('id-leo', 'Break it')
        const isInLesson = async () => (await load(`?topic=${TOPIC}`)).some((m: any) => m.id === id)
        expect(await isInLesson()).toBe(false)

        const fixed = await edit('id-leo', id, { text: 'Break it', replyToId: question })
        expect(fixed.body).toMatchObject({ topic: TOPIC, source: 'chat', replyText: 'What does she say?' })
        expect(await isInLesson()).toBe(true)

        expect((await edit('id-leo', id, { text: 'Break it', replyToId: null })).body.topic).toBe('chat')
        expect(await isInLesson()).toBe(false)
    })

    it('a message from a lesson goes back to its lesson', async () => {
        const general = await send('id-leo', 'Hi')
        const id = await send('id-kim', 'And this?', { source: LESSON, replyToId: general })
        expect((await load()).at(-1).topic).toBe('chat')
        expect((await edit('id-kim', id, { text: 'And this?', replyToId: null })).body.topic).toBe(TOPIC)
    })

    it('answers only older messages in the same chat', async () => {
        const id = await send('id-leo', 'first')
        const later = await send('id-kim', 'later')
        const elsewhere = (await call('id-luan', `/chats/${dm}/messages`)).body.messages[0].id
        for (const replyToId of [id, later, elsewhere, 999999, 'x'])
            expect((await edit('id-leo', id, { text: 'first', replyToId })).status).toBe(400)
    })

    it('deletes the text for real, also in the answers', async () => {
        const id = await send('id-leo', 'secret')
        await send('id-kim', 'What?', { replyToId: id })
        const { status, body } = await remove('id-leo', id)
        expect(status).toBe(200)
        expect(body.text).toBe('')
        expect(body.deletedAt).toBeGreaterThan(0)
        expect((await load()).at(-1)).toMatchObject({ replyToId: id, replyText: '' })
        const saved = await (env as any).DB.prepare('SELECT body FROM messages WHERE id = ?').bind(id).first()
        expect(saved.body).toBe('')
    })

    it('a deleted message can not change, or get new answers', async () => {
        const id = await send('id-leo', 'oops')
        await remove('id-leo', id)
        expect((await edit('id-leo', id, { text: 'back' })).status).toBe(404)
        expect((await remove('id-leo', id)).status).toBe(404)
        expect((await call('id-kim', `/chats/${chat}/messages`, message('?', { replyToId: id }))).status).toBe(400)
    })

    it('but an answer to it can still be edited', async () => {
        const id = await send('id-leo', 'gone soon')
        const answer = await send('id-kim', 'anser', { replyToId: id })
        await remove('id-leo', id)
        const { status, body } = await edit('id-kim', answer, { text: 'answer', replyToId: id })
        expect(status).toBe(200)
        expect(body).toMatchObject({ text: 'answer', replyToId: id })
    })

    it('a deleted message is not unread, and not the last one in the list', async () => {
        const last = await send('id-leo', 'stays')
        await call('id-kim', `/chats/${chat}/read`, { lastId: last })
        const id = await send('id-leo', 'goes')
        expect(await listed()).toMatchObject({ unread: 1, lastText: 'goes' })
        await remove('id-leo', id)
        expect(await listed()).toMatchObject({ unread: 0, lastText: 'stays' })
    })

    it('only the writer can do it', async () => {
        const id = await send('id-leo', 'mine')
        for (const user of ['id-kim', 'id-luan']) {
            expect((await edit(user, id, { text: 'hacked' })).status).toBe(404)
            expect((await remove(user, id)).status).toBe(404)
        }
        // not through another chat either
        expect((await call('id-leo', `/chats/${dm}/messages/${id}/edit`, { text: 'x' })).status).toBe(404)
        expect((await load()).at(-1).text).toBe('mine')
    })

    it('refuses empty and very long texts', async () => {
        const id = await send('id-leo', 'fine')
        for (const text of ['  ', 'a'.repeat(4001), 5, undefined])
            expect((await edit('id-leo', id, { text })).status).toBe(400)
    })

    it('after a block you can delete, but not edit', async () => {
        const id = await send('id-leo', 'hello?')
        await call('id-kim', `/chats/${chat}/block`, { blocked: true })
        expect((await edit('id-leo', id, { text: 'answer me' })).status).toBe(403)
        expect((await remove('id-leo', id)).status).toBe(200)
        await call('id-kim', `/chats/${chat}/block`, { blocked: false })
    })
})

describe('groups', () => {
    let group: number
    const create = (user: string, data = {}) =>
        call(user, '/groups', { title: 'Unit 34', usernames: ['bea', 'cal'], clientId: `group-id-${++lastId}`, ...data })
    const members = async (id: number, user = 'id-ana') => (await call(user, `/chats/${id}/members`)).body
    const listed = async (user: string) =>
        (await call(user, '/chats')).body.filter((chat: any) => chat.id === group)

    beforeAll(async () => {
        for (const name of ['ana', 'bea', 'cal', 'dan']) await call(`id-${name}`, '/me', { username: name })
        group = (await create('id-ana', { title: '  Unit 34 ', usernames: ['@Bea', 'cal', 'bea', 'ana', ' '] })).body.id
    })

    it('has a name, an owner, and each person once', async () => {
        expect(await members(group)).toEqual([
            { username: 'ana', isOwner: true },
            { username: 'bea', isOwner: false },
            { username: 'cal', isOwner: false },
        ])
        for (const user of ['id-ana', 'id-bea', 'id-cal'])
            expect(await listed(user)).toMatchObject([{ kind: 'group', title: 'Unit 34', lastText: null, unread: 0 }])
        expect(await listed('id-dan')).toEqual([])
    })

    it('a retry does not create it twice', async () => {
        const first = await create('id-ana', { clientId: 'same-group-id' })
        const second = await create('id-ana', { clientId: 'same-group-id' })
        expect(first.status).toBe(201)
        expect(second.body).toEqual(first.body)
    })

    it('another person can use the same ID for their own group', async () => {
        const first = await create('id-ana', { clientId: 'shared-group-id' })
        const other = await create('id-dan', { clientId: 'shared-group-id', title: 'Mine' })
        expect(other.body.id).not.toBe(first.body.id)
        expect((await members(first.body.id)).map((m: any) => m.username)).not.toContain('dan')
    })

    it('a message reaches everyone, with the names', async () => {
        delivered.length = 0
        const sent = await call('id-bea', `/chats/${group}/messages`, message('Hi all', { source: LESSON }))
        expect(sent.body).toMatchObject({ chatTitle: 'Unit 34', sender: 'bea', topic: TOPIC })
        await vi.waitFor(() => {
            const to = delivered.filter(({ message }) => message.id === sent.body.id).map(({ to }) => to)
            expect(to.sort()).toEqual(['id-ana', 'id-bea', 'id-cal'])
        })
        expect(await listed('id-ana')).toMatchObject([{ lastText: 'Hi all', lastSender: 'bea', unread: 1 }])
        expect(await listed('id-bea')).toMatchObject([{ unread: 0 }])
    })

    it('each person has their own unread number', async () => {
        const { body } = await call('id-cal', `/chats/${group}/messages`, message('Me too'))
        await call('id-ana', `/chats/${group}/read`, { lastId: body.id })
        expect(await listed('id-ana')).toMatchObject([{ unread: 0 }])
        expect(await listed('id-bea')).toMatchObject([{ unread: 1 }])
    })

    it('is private', async () => {
        expect((await call('id-dan', `/chats/${group}/members`)).status).toBe(404)
        expect((await call('id-dan', `/chats/${group}/messages`)).status).toBe(404)
        expect((await call('id-dan', `/chats/${group}/messages`, message('let me in'))).status).toBe(404)
    })

    it('a DM still has the name of the other person, and no owner', async () => {
        const { body } = await call('id-ana', '/dms', { username: 'bea' })
        const chats = (await call('id-ana', '/chats')).body
        expect(chats.find((chat: any) => chat.id === body.id)).toMatchObject({ kind: 'dm', title: 'bea' })
        expect((await members(body.id)).some((m: any) => m.isOwner)).toBe(false)
    })

    it.each([
        ['no name', { title: '  ' }, 400],
        ['a long name', { title: 'a'.repeat(51) }, 400],
        ['only me', { usernames: ['ana'] }, 400],
        ['no list', { usernames: 'bea' }, 400],
        ['too many people', { usernames: Array.from({ length: 20 }, (_, i) => `user${i}`) }, 400],
        ['an unknown person', { usernames: ['bea', 'nobody'] }, 404],
        ['no ID', { clientId: 5 }, 400],
    ])('refuses %s', async (_, data, status) => {
        expect((await create('id-ana', data)).status).toBe(status)
    })

    it('needs a username', async () => {
        expect((await create('id-new')).status).toBe(403)
    })

    it('a block works in both directions', async () => {
        const { body } = await call('id-dan', '/dms', { username: 'ana' })
        await call('id-dan', `/chats/${body.id}/block`, { blocked: true })
        for (const [user, other] of [['id-ana', 'dan'], ['id-dan', 'ana']]) {
            const refused = await create(user, { usernames: ['bea', other] })
            expect(refused.status).toBe(403)
            expect(refused.body.error).toBe(`You can't add @${other}`)
        }
        // other people are not affected
        expect((await create('id-bea', { usernames: ['ana', 'dan'] })).status).toBe(201)
    })

    it('counts as a new chat for the daily limit', async () => {
        for (let i = 0; i < 20; i++) expect((await create('id-cal', { usernames: ['bea'] })).status).toBe(201)
        expect((await create('id-cal', { usernames: ['bea'] })).status).toBe(429)
    })
})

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
            ; (env as any).PUSH_KEY = `${x}.${y}.${d}`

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
        expect(await open(pushes[0])).toEqual({
            chatId: chat, topic: 'chat', url: `/chat/?open=${chat}`, title: '@tom', body: 'New message',
        })
    })

    it('shows the name of the group', async () => {
        const data = { title: 'Friends', usernames: ['uma'], clientId: 'push-group-id' }
        const group = (await call('id-tom', '/groups', data)).body.id
        await call('id-tom', `/chats/${group}/messages`, message('Secret text'))
        await wait(250)
        expect(pushes.map((push) => push.to)).toEqual([url('uma-phone')])
        expect(await open(pushes[0])).toMatchObject({ title: '👥 Friends', body: 'New message from @tom' })
    })

    it('opens the page that the message is about', async () => {
        const sendFrom = async (user: string, more: object) =>
            (await call(user, `/chats/${chat}/messages`, message('Hi', more))).body.id as number
        const lesson = `/watch/?playlist=unit-34&slug=34-br-pr-blends-1&chat=${chat}`

        await sendFrom('id-tom', { source: { page: 'home' } })
        await wait(250)
        expect((await open(pushes.at(-1)!)).url).toBe(`/?chat=${chat}`)

        await sendFrom('id-tom', { source: LESSON })
        await wait(250)
        expect(await open(pushes.at(-1)!)).toMatchObject({ url: lesson, topic: TOPIC })

        // uma asks about the lesson, and tom answers from the full chat
        const question = await sendFrom('id-uma', { source: LESSON })
        await sendFrom('id-tom', { replyToId: question })
        await wait(250)
        const answer = new URL((await open(pushes.at(-1)!)).url, 'https://test')
        expect(answer.pathname).toBe('/watch/')
        expect(answer.searchParams.get('slug')).toBe('34-br-pr-blends-1')
        expect(answer.searchParams.get('playlist')).toBeTruthy()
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

    it('stays quiet if the message is deleted in time', async () => {
        const last = await send('id-tom')
        await call('id-uma', `/chats/${chat}/read`, { lastId: last })
        await wait(250)
        pushes = []

        const id = await send('id-tom')
        await call('id-tom', `/chats/${chat}/messages/${id}/delete`, {})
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