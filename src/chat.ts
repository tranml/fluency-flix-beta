import { env, exports, waitUntil } from 'cloudflare:workers'
import { Hono } from 'hono'
import type { AuthEnv } from './auth'
import { findPlaylist, findVideo, playlists } from './library'
import { notify, publicKey, saveDevice } from './push'

const PAGE_SIZE = 50
const MAX_LENGTH = 4000

// rate limits for each user
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const MESSAGES_PER_MINUTE = 30
const NEW_CHATS_PER_DAY = 20

const MAX_MEMBERS = 20 // in a group, with you
const MAX_TITLE = 50

const chat = new Hono<AuthEnv>()

// what the browser sent, or null if it isn't JSON
// `any` means "could be anything", so check every value before you use it
const readBody = (request: Request): Promise<any> => request.json().catch(() => null)

// "@Luan " and "luan" are the same username
const cleanUsername = (value: unknown) =>
    typeof value === 'string' ? value.trim().replace(/^@/, '').toLowerCase() : ''

const findUser = (id: string) =>
    env.DB.prepare('SELECT id, username FROM users WHERE id = ?')
        .bind(id)
        .first<{ id: string; username: string }>()

// who am I? username is null until I pick one
chat.get('/me', async (c) => {
    const id = c.get('userId')
    const user = await findUser(id)
    return c.json({ id, username: user?.username ?? null })
})

// pick my username (once)
chat.post('/me', async (c) => {
    const id = c.get('userId')
    const body = await readBody(c.req.raw)
    const username = cleanUsername(body?.username)

    if (!/^[a-z0-9_]{3,20}$/.test(username))
        return c.json({ error: 'Use 3 to 20 letters, numbers or _' }, 400)

    // if the ID or the username is already in the table, this does nothing
    await env.DB.prepare(
        'INSERT INTO users (id, username, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
    )
        .bind(id, username, Date.now())
        .run()

    const user = await findUser(id)
    if (!user) return c.json({ error: 'This username is taken' }, 409)
    if (user.username !== username) return c.json({ error: 'You already have a username' }, 409)
    return c.json(user, 201)
})

// my chats, newest first
chat.get('/chats', async (c) => {
    const { results } = await env.DB.prepare(
        `SELECT chats.id, chats.kind, COALESCE(chats.title, users.username) AS title,
       last.body AS lastText, writer.username AS lastSender,
       (SELECT COUNT(*) FROM (
         SELECT 1 FROM messages
          WHERE chat_id = chats.id AND id > mine.last_read_id AND sender_id <> mine.user_id
           AND deleted_at IS NULL
         LIMIT 100
       )) AS unread
     FROM members AS mine
     JOIN chats ON chats.id = mine.chat_id
      LEFT JOIN members AS other
       ON other.chat_id = chats.id AND other.user_id <> mine.user_id AND chats.kind = 'dm'
     LEFT JOIN users ON users.id = other.user_id
     LEFT JOIN messages AS last
        ON last.id = (SELECT MAX(id) FROM messages WHERE chat_id = chats.id AND deleted_at IS NULL)
          LEFT JOIN users AS writer ON writer.id = last.sender_id
     WHERE mine.user_id = ?
     ORDER BY COALESCE(last.created_at, chats.created_at) DESC`,
    )
        .bind(c.get('userId'))
        .all()
    return c.json(results)
})

// open a DM with someone; creates it the first time
chat.post('/dms', async (c) => {
    const me = await findUser(c.get('userId'))
    if (!me) return c.json({ error: 'Choose a username first' }, 403)

    const body = await readBody(c.req.raw)
    const username = cleanUsername(body?.username)
    const other = await env.DB.prepare('SELECT id, username FROM users WHERE username = ?')
        .bind(username)
        .first<{ id: string; username: string }>()

    if (!other) return c.json({ error: 'Nobody has this username' }, 404)
    if (other.id === me.id) return c.json({ error: 'This is your own username' }, 400)

    // sorted, so Luan → Mai and Mai → Luan give the same key
    const key = [me.id, other.id].sort().join(':')
    const addMember = env.DB.prepare(
        `INSERT INTO members (chat_id, user_id)
     SELECT id, ? FROM chats WHERE dm_key = ?
     ON CONFLICT DO NOTHING`,
    )

    // a batch is all or nothing, so a chat never exists without its members
    await env.DB.batch([
        env.DB.prepare(
            `INSERT INTO chats (kind, dm_key, created_at, created_by)
     SELECT 'dm', ?, ?, ?
     WHERE (SELECT COUNT(*) FROM chats WHERE created_by = ? AND created_at > ?) < ?
     ON CONFLICT DO NOTHING`,
        ).bind(key, Date.now(), me.id, me.id, Date.now() - DAY, NEW_CHATS_PER_DAY),
        addMember.bind(me.id, key),
        addMember.bind(other.id, key),
    ])

    const id = await env.DB.prepare('SELECT id FROM chats WHERE dm_key = ?').bind(key).first<number>('id')
    if (id === null) return c.json({ error: 'You started too many new chats today. Try again tomorrow' }, 429)
    return c.json({ id, title: other.username })
})

// create a group: { title: "Unit 34", usernames: ["mai", "john"], clientId: "..." }
chat.post('/groups', async (c) => {
    const me = await findUser(c.get('userId'))
    if (!me) return c.json({ error: 'Choose a username first' }, 403)

    const body = await readBody(c.req.raw)
    const title = typeof body?.title === 'string' ? body.title.trim() : ''
    if (!title) return c.json({ error: 'Give the group a name' }, 400)
    if (title.length > MAX_TITLE) return c.json({ error: `Use at most ${MAX_TITLE} characters for the name` }, 400)

    const clientId = body.clientId
    if (typeof clientId !== 'string' || clientId.length < 8 || clientId.length > 64)
        return c.json({ error: 'Bad client ID' }, 400)

    // a Set keeps each name only once
    const names = new Set<string>(Array.isArray(body.usernames) ? body.usernames.map(cleanUsername) : [])
    names.delete('')
    names.delete(me.username) // I'm always in my own group
    if (!names.size) return c.json({ error: 'Add at least one other person' }, 400)
    if (names.size >= MAX_MEMBERS) return c.json({ error: `A group can have at most ${MAX_MEMBERS} people` }, 400)

    // "?, ?, ?": one question mark for each name
    const marks = (list: unknown[]) => list.map(() => '?').join(', ')
    const { results: people } = await env.DB.prepare(
        `SELECT id, username FROM users WHERE username IN (${marks([...names])})`,
    )
        .bind(...names)
        .all<{ id: string; username: string }>()

    for (const { username } of people) names.delete(username)
    if (names.size) return c.json({ error: `Nobody has the username @${[...names][0]}` }, 404)

    const ids = people.map((person) => person.id)
    const blocked = await env.DB.prepare(
        `SELECT users.username FROM blocks
     JOIN users ON users.id IN (blocks.blocker_id, blocks.blocked_id) AND users.id <> ?
     WHERE (blocks.blocker_id = ? AND blocks.blocked_id IN (${marks(ids)}))
        OR (blocks.blocked_id = ? AND blocks.blocker_id IN (${marks(ids)}))`,
    )
        .bind(me.id, me.id, ...ids, me.id, ...ids)
        .first<string>('username')
    if (blocked) return c.json({ error: `You can't add @${blocked}` }, 403)

    // all or nothing, so a group never exists without its members
    await env.DB.batch([
        env.DB.prepare(
            `INSERT INTO chats (kind, title, client_id, created_at, created_by)
     SELECT 'group', ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM chats WHERE created_by = ? AND created_at > ?) < ?
     ON CONFLICT DO NOTHING`,
        ).bind(title, clientId, Date.now(), me.id, me.id, Date.now() - DAY, NEW_CHATS_PER_DAY),
        env.DB.prepare(
            `INSERT INTO members (chat_id, user_id)
     SELECT chats.id, users.id FROM chats, users
     WHERE chats.created_by = ? AND chats.client_id = ? AND users.id IN (${marks([me.id, ...ids])})
     ON CONFLICT DO NOTHING`,
        ).bind(me.id, clientId, me.id, ...ids),
    ])

    const group = await env.DB.prepare('SELECT id, kind, title FROM chats WHERE created_by = ? AND client_id = ?')
        .bind(me.id, clientId)
        .first()
    if (!group) return c.json({ error: 'You started too many new chats today. Try again tomorrow' }, 429)
    return c.json(group, 201)
})

// every route about one chat must ask this first
const isMember = async (chatId: number, userId: string) =>
    (await env.DB.prepare('SELECT 1 FROM members WHERE chat_id = ? AND user_id = ?')
        .bind(chatId, userId)
        .first()) !== null

// the people in a chat; the owner is the person who created the group
chat.get('/chats/:id/members', async (c) => {
    const chatId = Number(c.req.param('id'))
    if (!(await isMember(chatId, c.get('userId')))) return c.json({ error: 'Chat not found' }, 404)

    const { results } = await env.DB.prepare(
        `SELECT users.username, chats.kind = 'group' AND chats.created_by = users.id AS isOwner
     FROM members
     JOIN users ON users.id = members.user_id
     JOIN chats ON chats.id = members.chat_id
     WHERE members.chat_id = ?
     ORDER BY isOwner DESC, users.username`,
    )
        .bind(chatId)
        .all<{ username: string; isOwner: number }>()
    // the database says 1 or 0; true or false is nicer
    return c.json(results.map((row) => ({ username: row.username, isOwner: row.isOwner === 1 })))
})

// did one of the two people in this DM block the other? both can be true
async function findBlocks(chatId: number, userId: string) {
    const { results } = await env.DB.prepare(
        `SELECT blocks.blocker_id AS blocker
     FROM chats
     JOIN members AS a ON a.chat_id = chats.id
     JOIN members AS b ON b.chat_id = chats.id
     JOIN blocks ON blocks.blocker_id = a.user_id AND blocks.blocked_id = b.user_id
     WHERE chats.id = ? AND chats.kind = 'dm'`,
    )
        .bind(chatId)
        .all<{ blocker: string }>()

    return {
        byMe: results.some((row) => row.blocker === userId),
        byOther: results.some((row) => row.blocker !== userId),
    }
}

// block or unblock the other person in a DM: { blocked: true } or { blocked: false }
chat.post('/chats/:id/block', async (c) => {
    const chatId = Number(c.req.param('id'))
    const userId = c.get('userId')
    if (!(await isMember(chatId, userId))) return c.json({ error: 'Chat not found' }, 404)

    const body = await readBody(c.req.raw)
    if (typeof body?.blocked !== 'boolean') return c.json({ error: 'Say if you want to block or unblock' }, 400)

    const otherId = await env.DB.prepare(
        `SELECT members.user_id FROM members
     JOIN chats ON chats.id = members.chat_id
     WHERE chats.id = ? AND chats.kind = 'dm' AND members.user_id <> ?`,
    )
        .bind(chatId, userId)
        .first<string>('user_id')
    if (!otherId) return c.json({ error: 'You can only block someone in a DM' }, 400)

    if (body.blocked)
        await env.DB.prepare(
            'INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
        )
            .bind(userId, otherId, Date.now())
            .run()
    else
        await env.DB.prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?')
            .bind(userId, otherId)
            .run()

    return c.json({ blocked: body.blocked })
})

type MessageRow = {
    id: number
    chatId: number
    chatTitle: string | null // the group's name, or null in a DM
    senderId: string
    sender: string
    text: string
    createdAt: number
    source: 'chat' | 'home' | 'watch'
    playlist: string | null
    video: string | null
    time: number | null
    topic: string
    replyToId: number | null
    replyText: string | null
    replySender: string | null
    editedAt: number | null
    deletedAt: number | null
}

const SELECT_MESSAGES = `
      SELECT m.id, m.chat_id AS chatId, chats.title AS chatTitle, m.sender_id AS senderId, users.username AS sender,
    m.body AS text, m.created_at AS createdAt, m.source,
    m.source_playlist AS playlist, m.source_video AS video, m.source_time AS time,
    m.topic, m.reply_to_id AS replyToId,
      parent.body AS replyText, parent_user.username AS replySender,
    m.edited_at AS editedAt, m.deleted_at AS deletedAt
  FROM messages AS m
    JOIN chats ON chats.id = m.chat_id
  JOIN users ON users.id = m.sender_id
  LEFT JOIN messages AS parent ON parent.id = m.reply_to_id
  LEFT JOIN users AS parent_user ON parent_user.id = parent.sender_id`

// 'watch:34-br-pr-blends-1' → '34. Br and Pr Blends part 1/5'
function topicTitle(topic: string) {
    if (topic === 'chat') return 'Chat'
    if (topic === 'home') return 'Homepage'
    const slug = topic.slice('watch:'.length)
    return findVideo(slug)?.title ?? slug
}

// add the titles that people see
const toMessage = (row: MessageRow) => ({
    ...row,
    sourceTitle: topicTitle(row.source === 'watch' ? `watch:${row.video}` : row.source),
    topicTitle: topicTitle(row.topic),
})

// the page where people talk about this message; ?chat= opens the small chat there
function pageUrl({ chatId, topic, playlist, video }: MessageRow) {
    if (topic === 'home') return `/?chat=${chatId}`
    if (topic.startsWith('watch:')) {
        const slug = topic.slice('watch:'.length)
        // a reply from the full chat has no playlist, so take one that has this lesson
        const inPlaylist =
            video === slug ? playlist : playlists.find((p) => findPlaylist(p.slug)?.videos.some((v) => v.slug === slug))?.slug
        if (inPlaylist) return `/watch/?${new URLSearchParams({ playlist: inPlaylist, slug, chat: String(chatId) })}`
    }
    return `/chat/?open=${chatId}`
}

// ?before=ID gives older messages, ?after=ID gives newer ones, ?topic=... filters
chat.get('/chats/:id/messages', async (c) => {
    const chatId = Number(c.req.param('id'))
    if (!(await isMember(chatId, c.get('userId')))) return c.json({ error: 'Chat not found' }, 404)

    const before = c.req.query('before')
    const after = c.req.query('after')
    const topic = c.req.query('topic')

    let where = 'WHERE m.chat_id = ?'
    const values: (string | number)[] = [chatId]
    if (topic) {
        where += ' AND m.topic = ?'
        values.push(topic)
    }
    if (before) {
        where += ' AND m.id < ?'
        values.push(Number(before))
    }
    if (after) {
        where += ' AND m.id > ?'
        values.push(Number(after))
    }
    if (values.some((value) => Number.isNaN(value))) return c.json({ error: 'Bad message ID' }, 400)

    // ask for one extra row: if we get it, there are more pages
    const { results } = await env.DB.prepare(
        `${SELECT_MESSAGES} ${where} ORDER BY m.id ${after ? 'ASC' : 'DESC'} LIMIT ?`,
    )
        .bind(...values, PAGE_SIZE + 1)
        .all<MessageRow>()

    const hasMore = results.length > PAGE_SIZE
    const page = results.slice(0, PAGE_SIZE)
    if (!after) page.reverse() // always send oldest first
    const { byMe } = await findBlocks(chatId, c.get('userId'))
    return c.json({ messages: page.map(toMessage), hasMore, blocked: byMe })
})

// "I have read everything up to this message": { lastId: 105 }
// with a filter on, the page also says which topic it shows: { lastId: 105, topic: "home" }
chat.post('/chats/:id/read', async (c) => {
    const chatId = Number(c.req.param('id'))
    const userId = c.get('userId')
    if (!(await isMember(chatId, userId))) return c.json({ error: 'Chat not found' }, 404)

    const body = await readBody(c.req.raw)
    if (!Number.isSafeInteger(body?.lastId)) return c.json({ error: 'Bad message ID' }, 400)

    const topic = typeof body.topic === 'string' ? body.topic : null

    // the first unread message that the filter hides, if there is one
    const hidden =
        topic &&
        (await env.DB.prepare(
            `SELECT MIN(m.id) AS id FROM messages AS m
     JOIN members ON members.chat_id = m.chat_id AND members.user_id = ?
        WHERE m.chat_id = ? AND m.id > members.last_read_id AND m.sender_id <> ? AND m.topic <> ?
       AND m.deleted_at IS NULL`,
        )
            .bind(userId, chatId, userId, topic)
            .first<number | null>('id'))
    const lastId = hidden ? Math.min(body.lastId, hidden - 1) : body.lastId

    // MAX: the bookmark only moves forward
    // the inner SELECT: never past the last message that really exists in this chat
    await env.DB.prepare(
        `UPDATE members
     SET last_read_id = MAX(last_read_id, COALESCE(
       (SELECT MAX(id) FROM messages WHERE chat_id = ? AND id <= ?), 0))
     WHERE chat_id = ? AND user_id = ?`,
    )
        .bind(chatId, lastId, chatId, userId)
        .run()
    return c.json({ ok: true })
})

// tell every member's open tabs, including the sender's other tabs
async function deliver(message: ReturnType<typeof toMessage>) {
    const { results } = await env.DB.prepare('SELECT user_id AS id FROM members WHERE chat_id = ?')
        .bind(message.chatId)
        .all<{ id: string }>()

    // allSettled: if one delivery fails, the others still happen
    await Promise.allSettled(results.map(({ id }) => exports.ChatUser.getByName(id).deliver(message)))
}

const isSeconds = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0

// check what the browser says about where the message was sent from
function readSource(source: any) {
    if (source?.page === 'chat' || source?.page === 'home')
        return { page: source.page as string, playlist: null, video: null, time: null, topic: source.page as string }

    if (source?.page === 'watch') {
        const inPlaylist = findPlaylist(source.playlist)?.videos.some((v) => v.slug === source.video)
        if (!inPlaylist) return null
        return {
            page: 'watch',
            playlist: source.playlist as string,
            video: source.video as string,
            time: isSeconds(source.time) ? Math.floor(source.time) : null,
            topic: `watch:${source.video}`,
        }
    }
    return null
}

chat.post('/chats/:id/messages', async (c) => {
    const chatId = Number(c.req.param('id'))
    const userId = c.get('userId')
    if (!(await isMember(chatId, userId))) return c.json({ error: 'Chat not found' }, 404)

    const blocks = await findBlocks(chatId, userId)
    if (blocks.byMe) return c.json({ error: 'You blocked this person. Unblock them to write' }, 403)
    if (blocks.byOther) return c.json({ error: "You can't send messages to this person" }, 403)

    const body = await readBody(c.req.raw)
    const text = typeof body?.text === 'string' ? body.text.trim() : ''
    if (!text) return c.json({ error: 'Write a message first' }, 400)
    if (text.length > MAX_LENGTH) return c.json({ error: `Use at most ${MAX_LENGTH} characters` }, 400)

    const clientId = body.clientId
    if (typeof clientId !== 'string' || clientId.length < 8 || clientId.length > 64)
        return c.json({ error: 'Bad client ID' }, 400)

    const source = readSource(body.source)
    if (!source) return c.json({ error: 'Unknown source' }, 400)

    // a reply belongs to the same topic as the message it answers
    let topic = source.topic
    const replyToId = body.replyToId ?? null
    if (replyToId !== null) {
        const parent =
            typeof replyToId === 'number'
                ? await env.DB.prepare('SELECT topic FROM messages WHERE id = ? AND chat_id = ? AND deleted_at IS NULL')
                    .bind(replyToId, chatId)
                    .first<{ topic: string }>()
                : null
        if (!parent) return c.json({ error: 'The message you reply to was not found' }, 400)
        topic = parent.topic
    }

    // saves nothing if this is a retry (same client_id) or if the user is over the limit
    await env.DB.prepare(
        `INSERT INTO messages (chat_id, sender_id, client_id, body, created_at,
       source, source_playlist, source_video, source_time, reply_to_id, topic)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM messages WHERE sender_id = ? AND created_at > ?) < ?
     ON CONFLICT (sender_id, client_id) DO NOTHING`,
    )
        .bind(
            chatId, userId, clientId, text, Date.now(),
            source.page, source.playlist, source.video, source.time, replyToId, topic,
            userId, Date.now() - MINUTE, MESSAGES_PER_MINUTE,
        )
        .run()

    // read it back: this is the new message, or the first copy if this was a retry
    const row = await env.DB.prepare(
        `${SELECT_MESSAGES} WHERE m.sender_id = ? AND m.client_id = ?`,
    )
        .bind(userId, clientId)
        .first<MessageRow>()
    if (!row) return c.json({ error: "You're sending too fast. Wait a minute and try again" }, 429)
    if (row.chatId !== chatId) return c.json({ error: 'This client ID was already used' }, 409)

    const message = toMessage(row)
    waitUntil(deliver(message)) // continues after we answer, so sending feels fast
    // waits 3 seconds, then sends notifications
    waitUntil(notify({ ...message, url: pageUrl(row) }).catch(console.error))
    return c.json(message, 201)
})

// my own message, or null if it's not mine, not in this chat, or already deleted
const findMine = (chatId: number, messageId: number, userId: string) =>
    env.DB.prepare(
        `SELECT source, source_video AS video, topic, reply_to_id AS replyToId FROM messages
     WHERE id = ? AND chat_id = ? AND sender_id = ? AND deleted_at IS NULL`,
    )
        .bind(messageId, chatId, userId)
        .first<{ source: string; video: string | null; topic: string; replyToId: number | null }>()

// read a message after we changed it, and show the change to everyone in the chat
async function sendChange(messageId: number) {
    const row = await env.DB.prepare(`${SELECT_MESSAGES} WHERE m.id = ?`).bind(messageId).first<MessageRow>()
    const message = toMessage(row!)
    waitUntil(deliver(message))
    return message
}

// change my message: { text: "new text", replyToId: 105 }; replyToId is null if it answers nothing
chat.post('/chats/:id/messages/:messageId/edit', async (c) => {
    const chatId = Number(c.req.param('id'))
    const messageId = Number(c.req.param('messageId'))
    const userId = c.get('userId')
    if (!(await isMember(chatId, userId))) return c.json({ error: 'Chat not found' }, 404)

    // without this, someone who is blocked could still write by editing an old message
    const blocks = await findBlocks(chatId, userId)
    if (blocks.byMe || blocks.byOther) return c.json({ error: "You can't edit messages in this chat now" }, 403)

    const body = await readBody(c.req.raw)
    const text = typeof body?.text === 'string' ? body.text.trim() : ''
    if (!text) return c.json({ error: 'Write a message first' }, 400)
    if (text.length > MAX_LENGTH) return c.json({ error: `Use at most ${MAX_LENGTH} characters` }, 400)

    const mine = await findMine(chatId, messageId, userId)
    if (!mine) return c.json({ error: "You can't edit this message" }, 404)

    // another reply also means another topic, so the message moves to the right place
    let topic = mine.topic
    const replyToId = body.replyToId ?? null
    if (replyToId === null) {
        topic = mine.source === 'watch' ? `watch:${mine.video}` : mine.source // where it was written
    } else if (replyToId !== mine.replyToId) {
        // "id < ?": you can only answer something that was there before
        const parent =
            typeof replyToId === 'number'
                ? await env.DB.prepare(
                    'SELECT topic FROM messages WHERE id = ? AND id < ? AND chat_id = ? AND deleted_at IS NULL',
                )
                    .bind(replyToId, messageId, chatId)
                    .first<{ topic: string }>()
                : null
        if (!parent) return c.json({ error: 'A message can only answer an older message' }, 400)
        topic = parent.topic
    }

    // MAX: each version gets a higher number than the one before, also if two arrive together
    await env.DB.prepare(
        `UPDATE messages
     SET body = ?, reply_to_id = ?, topic = ?, edited_at = MAX(?, COALESCE(edited_at, 0) + 1)
     WHERE id = ? AND deleted_at IS NULL`,
    )
        .bind(text, replyToId, topic, Date.now(), messageId)
        .run()
    return c.json(await sendChange(messageId))
})

// delete my message, also if one of us blocked the other
chat.post('/chats/:id/messages/:messageId/delete', async (c) => {
    const chatId = Number(c.req.param('id'))
    const messageId = Number(c.req.param('messageId'))
    const userId = c.get('userId')
    if (!(await isMember(chatId, userId))) return c.json({ error: 'Chat not found' }, 404)
    if (!(await findMine(chatId, messageId, userId))) return c.json({ error: "You can't delete this message" }, 404)

    // erase the text, but keep the row
    await env.DB.prepare(`UPDATE messages SET body = '', deleted_at = ? WHERE id = ?`)
        .bind(Date.now(), messageId)
        .run()
    return c.json(await sendChange(messageId))
})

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
chat.post('/ticket', async (c) => {
    const userId = c.get('userId')
    const ticket: string = await exports.ChatUser.getByName(userId).createTicket()
    return c.json({ user: userId, ticket })
})

export default chat
