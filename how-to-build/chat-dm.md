# How to build: the chat page

You will build a `/chat/` page, a small version of Telegram for two people at a time:

```
┌──────────────────┬──────────────────────────────────┐
│ @luan            │ @mai                             │
│ [username] [Go]  ├──────────────────────────────────┤
├──────────────────┤ What does he say here?           │
│ @mai             │ 34. Br and Pr Blends · 1:03 Reply│
│ What does he...  │                                  │
│ @john            │          He says "bring".        │
│ See you!         │          From Chat  Reply  10:42 │
│                  ├──────────────────────────────────┤
│                  │ [Write a message...]      [Send] │
└──────────────────┴──────────────────────────────────┘
```

When you finish:

- each person picks a unique username, such as `@luan`
- you start a direct message (DM) by typing a username
- messages are saved, and appear on the other person's screen without a refresh
- each message shows where it was sent from, and you can filter by it
- if the internet drops, the page reconnects and gets what it missed

Everything here runs **on your computer only**. [Before you deploy](#before-you-deploy) says what is needed to put it online.

## The main idea

```
  Luan's browser                                        Mai's browser
       │                                                      ▲
       │ 1. "Please save this message"                        │ 4. "New message!"
       ▼                                                      │
     Hono  ──── 2. save ────▶  D1 database                    │
       │                                                      │
       └─────── 3. tell Mai ────▶  Mai's ChatUser object ─────┘
```

There are two separate jobs:

1. **Saving.** The database keeps every message. This is the truth.
2. **Telling.** A live connection says "there is a new message". This is only for speed.

If telling fails, nothing is lost: the message is already saved, and the page gets it later. Remember this rule, because it explains most of the code.

### Words you will meet

| Word | Meaning |
|---|---|
| **Worker** | Your server code, running on Cloudflare. Ours is the Hono app in `src/` |
| **Route** | One address the server answers, such as `GET /api/chat/me` |
| **D1** | Cloudflare's database. You talk to it in SQL |
| **Migration** | A file of SQL that creates or changes tables |
| **WebSocket** | A connection that stays open, so the server can speak first |
| **Durable Object** | A small object on the server with its own memory. We use one per user to hold their WebSockets |
| **Ticket** | A random password that works once and expires after 30 seconds. It opens the WebSocket |

### The files

| File | Job |
|---|---|
| `migrations/0001_chat.sql` | the tables |
| `scripts/migrate-local.mjs` | creates the tables on your computer |
| `src/chat.ts` | the chat routes |
| `src/chat-user.ts` | the Durable Object that delivers messages |
| `chat/chat-client.js` | talks to the server. Knows nothing about the HTML |
| `chat/index.html` | the page and its CSS |
| `chat/chat.js` | draws the page and handles clicks |
| `test/chat.test.ts` | checks the routes |

You will also make small changes to files you already have.

Why two JavaScript files for one page? Later you want a small chat on the homepage and the watch page. They can import `chat-client.js` and draw their own box.

## Before you start

1. **Commit your work**, so you can always go back.
2. Run `bun run test`. If a test fails *before* you start, write down which one, so you don't blame the chat for it later.

How to read the steps:

- **Create**: make a new file with this code.
- **Add at the end of**: paste below everything already in the file.
- **Find / Replace with**: use Ctrl+F in your editor to find the first block, and put the second block in its place.

Do the steps in order. Some files are built in parts, so an editor may show red lines until the step is finished. Each step ends with a **Check**. If a check fails, stop and fix it before you go on.

---

## Step 1: Create the tables

A table is like a spreadsheet. We need four:

| Table | One row for each |
|---|---|
| `users` | person who picked a username |
| `chats` | conversation |
| `members` | person in a conversation |
| `messages` | message |

Why is `members` its own table? A DM has two members, and a group has many. With a separate table, groups will need no redesign.

### 1a. The SQL

**Create** `migrations/0001_chat.sql`:

```sql
CREATE TABLE users (
  id TEXT PRIMARY KEY,              -- the Firebase user ID
  username TEXT NOT NULL UNIQUE,    -- always lowercase, without the @
  created_at INTEGER NOT NULL       -- times are in milliseconds, like Date.now()
);

CREATE TABLE chats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('dm', 'group')),
  dm_key TEXT UNIQUE,               -- both user IDs, so two people have only one DM
  created_at INTEGER NOT NULL
);

CREATE TABLE members (
  chat_id INTEGER NOT NULL REFERENCES chats(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY (chat_id, user_id)
);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL REFERENCES chats(id),
  sender_id TEXT NOT NULL REFERENCES users(id),
  client_id TEXT NOT NULL,          -- made by the browser, so a retry is not saved twice
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,

  -- where the message was sent from
  source TEXT NOT NULL CHECK (source IN ('chat', 'home', 'watch')),
  source_playlist TEXT,             -- only for 'watch'
  source_video TEXT,                -- only for 'watch'
  source_time INTEGER,              -- seconds into the video, if known

  reply_to_id INTEGER REFERENCES messages(id),
  topic TEXT NOT NULL,              -- 'chat', 'home' or 'watch:<video slug>'

  UNIQUE (sender_id, client_id)
);

CREATE INDEX members_by_user ON members (user_id);
CREATE INDEX messages_by_chat ON messages (chat_id, id);
CREATE INDEX messages_by_topic ON messages (chat_id, topic, id);
```

- `UNIQUE` makes the database refuse a second row with the same value. The database can't forget this rule, even if our code has a bug.
- `AUTOINCREMENT` gives each message a bigger ID than the one before. So "sort by ID" means "sort by time".
- An **index** is like the index of a book. It finds "all messages in chat 5" without reading every message.
- `source` and `topic` look similar. [Step 6](#step-6-source-labels-reply-and-the-filter) explains the difference.

### 1b. Tell the project about the database

**In** `cloudflare.config.ts`, **find:**

```ts
      FIREBASE_PROJECT_ID: bindings.text("fluency-fetch"),
```

**Replace with:**

```ts
      FIREBASE_PROJECT_ID: bindings.text("fluency-fetch"),
      DB: bindings.d1(),
```

This is called a **binding**. It gives our code the database under the name `DB`.

### 1c. A script that creates the tables

Cloudflare's own command, `cf d1 migrations apply`, wants the ID of a real online database. You don't have one yet, so we use a small script for your computer.

**Create** `scripts/migrate-local.mjs`:

```js
// Creates the tables in your LOCAL database. It never touches Cloudflare.
// Run it with: bun run db:local
import { readdirSync, readFileSync } from 'node:fs'
import { Miniflare } from 'miniflare' // the simulator that `cf dev` uses

const simulator = new Miniflare({
  resourcePersistencePath: '.cloudflare/state/v3', // where `cf dev` keeps its data
  workers: [
    {
      config: {
        // the same names as in cloudflare.config.ts, so we open the same database
        name: 'fluency-flix-beta',
        compatibilityDate: '2026-12-17',
        env: { DB: { type: 'd1' } },
        // an empty Worker: we only need its database
        manifest: {
          mainModule: 'empty.js',
          modules: { 'empty.js': { type: 'esm', contents: 'export default {}' } },
        },
      },
    },
  ],
})

try {
  const db = await simulator.getD1Database('DB')

  // the same list that `cf d1 migrations` keeps, so each file runs only once
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS d1_migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE,
        applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`,
    )
    .run()

  const files = readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()

  for (const name of files) {
    const done = await db.prepare('SELECT id FROM d1_migrations WHERE name = ?').bind(name).first()
    if (done) {
      console.log(`${name}: already done`)
      continue
    }

    // remove comments, then split the file into statements
    const statements = readFileSync(`migrations/${name}`, 'utf8')
      .replace(/--.*$/gm, '')
      .split(';')
      .map((sql) => sql.trim())
      .filter(Boolean)

    // a batch is all or nothing: if one statement fails, none are saved
    await db.batch([
      ...statements.map((sql) => db.prepare(sql)),
      db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').bind(name),
    ])
    console.log(`${name}: created`)
  }
} finally {
  await simulator.dispose()
}
```

You don't need to understand all of this file. It opens the local database, runs each `.sql` file that hasn't run yet, and writes down its name.

**In** `package.json`, **find:**

```json
    "test": "vitest run",
```

**Replace with:**

```json
    "db:local": "node scripts/migrate-local.mjs",
    "test": "vitest run",
```

**Run:**

```txt
bun run db:local
bun run typecheck
```

**Check:** the first command says `0001_chat.sql: created`. Run it again and it says `already done`. The second command shows no errors.

> **Rule for later:** never edit a migration that has already run. To change a table, add a new file, such as `0002_groups.sql`.

---

## Step 2: Remember who is calling

`src/auth.ts` checks the login, but then forgets who the user is. Chat needs the user ID.

**In** `src/auth.ts`, **find:**

```ts
export const requireAuth = defineMiddleware(async (c, next) => {
```

**Replace with:**

```ts
// what requireAuth leaves behind for the routes: c.get('userId')
export type AuthEnv = { Variables: { userId: string } }

export const requireAuth = defineMiddleware<AuthEnv>(async (c, next) => {
```

**In** `src/auth.ts`, **find:**

```ts
        if (!payload.sub) throw new Error('Token has no user ID')
```

**Replace with:**

```ts
        if (!payload.sub) throw new Error('Token has no user ID')
        c.set('userId', payload.sub)
```

The user ID comes from the login token, which Google signed. **Never** take it from the request body: anyone could write someone else's ID there.

**Check:** `bun run typecheck` shows no errors.

---

## Step 3: The chat routes

All the routes go in one new file. We build it in four parts.

### 3a. Usernames

**Create** `src/chat.ts`:

```ts
import { env } from 'cloudflare:workers'
import { Hono } from 'hono'
import type { AuthEnv } from './auth'
import { findPlaylist, findVideo } from './library'

const PAGE_SIZE = 50
const MAX_LENGTH = 4000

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
```

- The `?` marks are filled in by `.bind(...)`. **Always** do it this way. If you glue user text into SQL, someone can type SQL and run it on your database.
- Why not check "is it taken?" first and then insert? Two people could check at the same moment and both see "free". Here we insert, let the database decide, and then look at what happened.
- `400`, `404` and `409` are standard codes: bad request, not found, conflict.

### 3b. Chats

**Add at the end of** `src/chat.ts`:

```ts
// my chats, newest first
chat.get('/chats', async (c) => {
  const { results } = await env.DB.prepare(
    `SELECT chats.id, users.username AS title, last.body AS lastText
     FROM members AS mine
     JOIN chats ON chats.id = mine.chat_id
     JOIN members AS other ON other.chat_id = chats.id AND other.user_id <> mine.user_id
     JOIN users ON users.id = other.user_id
     LEFT JOIN messages AS last
       ON last.id = (SELECT MAX(id) FROM messages WHERE chat_id = chats.id)
     WHERE mine.user_id = ? AND chats.kind = 'dm'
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
      "INSERT INTO chats (kind, dm_key, created_at) VALUES ('dm', ?, ?) ON CONFLICT DO NOTHING",
    ).bind(key, Date.now()),
    addMember.bind(me.id, key),
    addMember.bind(other.id, key),
  ])

  const id = await env.DB.prepare('SELECT id FROM chats WHERE dm_key = ?').bind(key).first<number>('id')
  return c.json({ id, title: other.username })
})
```

How to read the first query: start with *my* rows in `members`, find those chats, find the *other* member of each one, and get their name. `JOIN` connects two tables. `LEFT JOIN` also keeps chats that have no messages yet.

### 3c. Reading messages

**Add at the end of** `src/chat.ts`:

```ts
// every route about one chat must ask this first
const isMember = async (chatId: number, userId: string) =>
  (await env.DB.prepare('SELECT 1 FROM members WHERE chat_id = ? AND user_id = ?')
    .bind(chatId, userId)
    .first()) !== null

type MessageRow = {
  id: number
  chatId: number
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
}

const SELECT_MESSAGES = `
  SELECT m.id, m.chat_id AS chatId, m.sender_id AS senderId, users.username AS sender,
    m.body AS text, m.created_at AS createdAt, m.source,
    m.source_playlist AS playlist, m.source_video AS video, m.source_time AS time,
    m.topic, m.reply_to_id AS replyToId,
    parent.body AS replyText, parent_user.username AS replySender
  FROM messages AS m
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
  return c.json({ messages: page.map(toMessage), hasMore })
})
```

- `isMember` **is the most important line for privacy.** Chat IDs are simple numbers, so anyone can guess one. Without this check, a user could read other people's messages.
- We answer "Chat not found", not "You are not allowed". That way, a stranger doesn't learn that the chat exists.
- Titles are not saved in the message. If you rename a lesson, old messages show the new name.

### 3d. Sending messages

**Add at the end of** `src/chat.ts`:

```ts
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
        ? await env.DB.prepare('SELECT topic FROM messages WHERE id = ? AND chat_id = ?')
            .bind(replyToId, chatId)
            .first<{ topic: string }>()
        : null
    if (!parent) return c.json({ error: 'The message you reply to was not found' }, 400)
    topic = parent.topic
  }

  // a retry has the same client_id, so it does nothing here
  await env.DB.prepare(
    `INSERT INTO messages (chat_id, sender_id, client_id, body, created_at,
       source, source_playlist, source_video, source_time, reply_to_id, topic)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (sender_id, client_id) DO NOTHING`,
  )
    .bind(
      chatId, userId, clientId, text, Date.now(),
      source.page, source.playlist, source.video, source.time, replyToId, topic,
    )
    .run()

  // read it back: this is the new message, or the first copy if this was a retry
  const row = await env.DB.prepare(
    `${SELECT_MESSAGES} WHERE m.sender_id = ? AND m.client_id = ? AND m.chat_id = ?`,
  )
    .bind(userId, clientId, chatId)
    .first<MessageRow>()
  if (!row) return c.json({ error: 'This client ID was already used' }, 409)

  const message = toMessage(row)
  return c.json(message, 201)
})

export default chat
```

**Why** `clientId`**?** Imagine you press Send, the server saves the message, and then your Wi-Fi drops before the answer arrives. The page thinks it failed, so you press Send again. Both tries carry the same `clientId`, so the message is saved once.

### 3e. Connect the routes to the app

**In** `src/index.ts`, **find:**

```ts
import { requireAuth } from './auth'
```

**Replace with:**

```ts
import { requireAuth } from './auth'
import chat from './chat'
```

**In** `src/index.ts`, **find:**

```ts
app.get('/api/videos', (c) => c.json(allVideos()))
```

**Replace with:**

```ts
app.route('/api/chat', chat)

app.get('/api/videos', (c) => c.json(allVideos()))
```

`/me` in `chat.ts` is now `/api/chat/me`. It's below `app.use('/api/*', requireAuth)`, so every chat route needs a login.

**Run:**

```txt
bun run typecheck
bunx hono request /api/chat/me
```

**Check:** no type errors, and the second command shows `"status": 401` with `Please log in`. That's correct: the route exists, and it's protected.

---

## Step 4: The page

### 4a. The HTML and CSS

It's long, but it's only the look of the page. The colors come from `DESIGN-SYSTEM/FluencyFetch_DESIGN_SYSTEM.md`.

**Create** `chat/index.html`:

```html
<!doctype html>
<html lang="en">

<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Chat | FLUENCY FLIX BETA</title>
  <style>
    :root {
      color-scheme: dark;
      --ffcom-primary: #086bff;
      --ffcom-primary-hover: #0645c8;
      --ffcom-cyan: #00d4ff;
      --ffcom-bg: #030817;
      --ffcom-bg-secondary: #0a1530;
      --ffcom-surface: #0d1b3a;
      --ffcom-surface-raised: #102653;
      --ffcom-border: #19376b;
      --ffcom-text: #f4f7ff;
      --ffcom-text-muted: #a8b6d3;
    }

    * {
      box-sizing: border-box;
    }

    [hidden] {
      display: none !important;
    }

    body {
      display: flex;
      flex-direction: column;
      height: 100dvh;
      margin: 0;
      font-family: Inter, system-ui, sans-serif;
      background: var(--ffcom-bg);
      color: var(--ffcom-text);
    }

    a {
      color: var(--ffcom-cyan);
    }

    button,
    input,
    textarea {
      min-height: 44px;
      padding: 8px 14px;
      border: 1px solid var(--ffcom-border);
      border-radius: 12px;
      font: inherit;
      color: var(--ffcom-text);
      background: var(--ffcom-bg-secondary);
    }

    button {
      cursor: pointer;
    }

    button.primary {
      border-color: var(--ffcom-primary);
      background: var(--ffcom-primary);
      color: #fff;
      font-weight: 600;
    }

    button.primary:hover {
      background: var(--ffcom-primary-hover);
    }

    button:disabled {
      border-color: transparent;
      background: #334155;
      color: #cbd5e1;
      cursor: default;
    }

    :focus-visible {
      outline: 2px solid var(--ffcom-cyan);
      outline-offset: 2px;
    }

    /* ---------- top bar ---------- */

    .top {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 16px;
      padding: 10px 16px;
      border-bottom: 1px solid var(--ffcom-border);
    }

    .top p {
      margin: 0;
    }

    #status {
      color: var(--ffcom-text-muted);
    }

    #connection {
      margin-left: auto;
      font-size: 14px;
      color: var(--ffcom-text-muted);
    }

    /* ---------- choose a username ---------- */

    #username-form {
      width: min(420px, 100% - 32px);
      margin: 48px auto;
      padding: 24px;
      border: 1px solid var(--ffcom-border);
      border-radius: 16px;
      background: var(--ffcom-surface);
    }

    #username-form input {
      width: 100%;
      margin: 8px 0 16px;
    }

    /* ---------- two columns ---------- */

    #chat-app {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: 300px minmax(0, 1fr);
    }

    .sidebar {
      display: flex;
      flex-direction: column;
      min-height: 0;
      border-right: 1px solid var(--ffcom-border);
      background: var(--ffcom-bg-secondary);
    }

    #dm-form {
      display: flex;
      gap: 8px;
      padding: 12px;
    }

    #dm-form input {
      flex: 1;
      min-width: 0;
    }

    #chats {
      flex: 1;
      margin: 0;
      padding: 0 8px;
      overflow-y: auto;
      list-style: none;
    }

    #chats button {
      display: block;
      width: 100%;
      margin-bottom: 4px;
      border-color: transparent;
      background: transparent;
      text-align: left;
    }

    #chats button:hover {
      background: var(--ffcom-surface);
    }

    #chats button[aria-current="true"] {
      border-color: var(--ffcom-primary);
      background: var(--ffcom-surface-raised);
    }

    #chats strong,
    #chats span {
      display: block;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    #chats span {
      font-size: 14px;
      color: var(--ffcom-text-muted);
    }

    /* ---------- conversation ---------- */

    .conversation {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
    }

    #no-chat {
      margin: auto;
      padding: 16px;
      color: var(--ffcom-text-muted);
    }

    #open-chat {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }

    .bar {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 8px 16px;
      border-bottom: 1px solid var(--ffcom-border);
    }

    .bar h2 {
      margin: 0;
      font-size: 18px;
    }

    .bar span {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    #back {
      display: none;
    }

    #scroller {
      flex: 1;
      min-height: 0;
      padding: 16px;
      overflow-y: auto;
    }

    #messages {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .message {
      align-self: flex-start;
      max-width: min(560px, 85%);
      padding: 8px 12px;
      border-radius: 16px;
      background: var(--ffcom-surface-raised);
    }

    .message.mine {
      align-self: flex-end;
      background: var(--ffcom-primary-hover);
    }

    .message p {
      margin: 0;
      overflow-wrap: anywhere;
      white-space: pre-wrap;
      line-height: 1.5;
    }

    .message .quote {
      margin-bottom: 6px;
      padding-left: 8px;
      border-left: 3px solid var(--ffcom-cyan);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 14px;
    }

    .meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0 12px;
      font-size: 13px;
      color: #d5def2;
    }

    .meta button {
      min-height: 28px;
      padding: 0;
      border: 0;
      background: none;
      color: inherit;
      text-align: left;
      text-decoration: underline;
    }

    .meta a {
      color: inherit;
    }

    #send-form {
      display: flex;
      align-items: flex-end;
      gap: 8px;
      padding: 12px 16px;
      border-top: 1px solid var(--ffcom-border);
    }

    #text {
      flex: 1;
      min-width: 0;
      resize: none;
    }

    /* ---------- phones: one column at a time ---------- */

    @media (max-width: 700px) {
      #chat-app {
        grid-template-columns: minmax(0, 1fr);
      }

      #back {
        display: block;
      }

      #chat-app:not(.chat-open) .conversation,
      #chat-app.chat-open .sidebar {
        display: none;
      }
    }
  </style>
</head>

<body>
  <header class="top">
    <a href="/">← Home</a>
    <p id="status" role="status">Loading...</p>
    <span id="connection"></span>
  </header>

  <form id="username-form" hidden>
    <h1>Choose a username</h1>
    <label for="username">Other people use it to find you. You can't change it later.</label>
    <input id="username" placeholder="luan" maxlength="21" autocomplete="off" autocapitalize="none"
      spellcheck="false" required />
    <button class="primary">Start chatting</button>
  </form>

  <main id="chat-app" hidden>
    <section class="sidebar" aria-label="Chats">
      <form id="dm-form">
        <input id="dm-username" placeholder="Username" aria-label="Username to chat with" maxlength="21"
          autocomplete="off" autocapitalize="none" spellcheck="false" required />
        <button class="primary">Chat</button>
      </form>
      <ul id="chats"></ul>
    </section>

    <section class="conversation" aria-label="Conversation">
      <p id="no-chat">Choose a chat, or type a username to start one.</p>

      <div id="open-chat" hidden>
        <div class="bar">
          <button type="button" id="back">← Chats</button>
          <h2 id="chat-title"></h2>
        </div>

        <div class="bar" id="filter-bar" hidden>
          <span id="filter-text"></span>
          <button type="button" id="show-all">Show all</button>
        </div>

        <div id="scroller">
          <button type="button" id="older" hidden>Load older messages</button>
          <ol id="messages" role="log" aria-label="Messages"></ol>
        </div>

        <div class="bar" id="reply-bar" hidden>
          <span id="reply-text"></span>
          <button type="button" id="cancel-reply">Cancel</button>
        </div>

        <form id="send-form">
          <textarea id="text" rows="1" maxlength="4000" placeholder="Write a message..."
            aria-label="Message"></textarea>
          <button class="primary" id="send">Send</button>
        </form>
      </div>
    </section>
  </main>

  <script src="https://code.jquery.com/jquery-3.7.1.min.js"></script>
  <script type="module" src="/chat/chat.js"></script>
</body>

</html>
```

The filter bar and the reply bar are `hidden`. We switch them on in Step 6.

### 4b. Add the page to the build

**In** `vite.config.ts`, **find:**

```ts
"stats/index.html"]
```

**Replace with:**

```ts
"stats/index.html", "chat/index.html"]
```

### 4c. Link to it, and come back after signing in

**In** `index.html`, **find:**

```html
    <p><a href="/stats/">My statistics</a></p>
```

**Replace with:**

```html
    <p><a href="/chat/">Chat</a></p>
    <p><a href="/stats/">My statistics</a></p>
```

**In** `home.js`, **find:**

```js
    url.pathname.startsWith("/watch/") || url.pathname === "/stats/";
```

**Replace with:**

```js
    url.pathname.startsWith("/watch/") ||
    url.pathname === "/stats/" ||
    url.pathname === "/chat/";
```

**Check:** run `bun run dev`, sign in, and click **Chat**. You see a dark page that says "Loading...". It stays there, because we haven't written `chat.js`.

---

## Step 5: Make the page work

### 5a. The part that talks to the server

**Create** `chat/chat-client.js`:

```js
// Talks to the chat server. It never touches the HTML, so any page can use it.
import { auth } from "/firebase.js";

async function api(path, data) {
  const token = await auth.currentUser.getIdToken();
  return $.ajax({
    url: `/api/chat${path}`,
    method: data ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}` },
    ...(data && { contentType: "application/json", data: JSON.stringify(data) }),
  });
}

// the server's own words if it sent any, or a general message
export const errorText = (error) =>
  error.responseJSON?.error ?? "Something went wrong. Please try again.";

// getSource says where the user is now, for example { page: "chat" }
export function createChatClient({ getSource }) {
  return {
    me: () => api("/me"),
    setUsername: (username) => api("/me", { username }),
    chats: () => api("/chats"),
    openDm: (username) => api("/dms", { username }),

    // options: { before, topic }
    messages: (chatId, options = {}) =>
      api(`/chats/${chatId}/messages?${new URLSearchParams(options)}`),

    send: (chatId, { text, clientId, replyToId }) =>
      api(`/chats/${chatId}/messages`, { text, clientId, replyToId, source: getSource() }),
  };
}
```

- `api()` is the same idea as in `watch.js`: get a fresh token, then ask.
- `getSource` is a **function**, not a value. On the watch page, a user can switch lessons without a reload. Asking at the moment of sending always gives the right lesson.

### 5b. Start the page

**Create** `chat/chat.js`:

```js
import { auth } from "/firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import { createChatClient, errorText } from "/chat/chat-client.js";

let me = null; // { id, username }
let current = null; // the open chat: { id, title }
let topic = null; // the filter, or null to show everything
let replyTo = null; // the message we are answering
let unsent = null; // the last message that we tried to send
let loadNumber = 0; // ignores slow answers for a chat the user already left

const client = createChatClient({ getSource: () => ({ page: "chat" }) });

function showError(error) {
  $("#status").text(errorText(error));
  console.error(error);
}

async function startChatting() {
  $("#username-form").prop("hidden", true);
  $("#chat-app").prop("hidden", false);
  $("#status").text(`You are @${me.username}`);
  await loadChats();
}

onAuthStateChanged(auth, async (user) => {
  if (!user) return location.replace(`/?${new URLSearchParams({ next: "/chat/" })}`);
  if (me && me.id !== user.uid) return location.reload(); // another account
  if (me) return;

  try {
    me = await client.me();
    if (me.username) return await startChatting();
    $("#status").text("");
    $("#username-form").prop("hidden", false);
  } catch (error) {
    showError(error);
  }
});

$("#username-form").on("submit", async (event) => {
  event.preventDefault();
  try {
    me = await client.setUsername($("#username").val());
    await startChatting();
  } catch (error) {
    showError(error);
  }
});
```

`event.preventDefault()` stops the browser from reloading the page, which is what forms do normally.

### 5c. The chat list

**Add at the end of** `chat/chat.js`:

```js
/* ---------- chat list ---------- */

async function loadChats() {
  const chats = await client.chats();
  $("#chats")
    .empty()
    .append(
      chats.map((chat) =>
        $("<li>").append(
          $("<button>", { type: "button", "data-id": chat.id })
            .append(
              $("<strong>", { text: `@${chat.title}` }),
              $("<span>", { text: chat.lastText ?? "No messages yet" }),
            )
            .on("click", () => openChat(chat)),
        ),
      ),
    );
  markCurrentChat();
}

function markCurrentChat() {
  $("#chats button").removeAttr("aria-current");
  if (current) $(`#chats button[data-id="${current.id}"]`).attr("aria-current", "true");
}

$("#dm-form").on("submit", async (event) => {
  event.preventDefault();
  try {
    const chat = await client.openDm($("#dm-username").val());
    $("#dm-username").val("");
    $("#status").text(`You are @${me.username}`);
    openChat(chat);
    await loadChats();
  } catch (error) {
    showError(error);
  }
});
```

**Safety rule:** always show user text with `text`, never with `html`. With `html`, someone could send a message that contains a `<script>`, and it would run in the other person's browser.

### 5d. The conversation

**Add at the end of** `chat/chat.js`:

```js
/* ---------- conversation ---------- */

const formatDate = (time) =>
  new Date(time).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

function messageRow(message) {
  return $("<li>", { class: "message", "data-id": message.id })
    .toggleClass("mine", message.senderId === me.id)
    .append(
      $("<p>", { text: message.text }),
      $("<div>", { class: "meta" }).append($("<span>", { text: formatDate(message.createdAt) })),
    );
}

// put a message in its place; does nothing if it's already on the page
function addMessage(message) {
  const rows = $("#messages").children().toArray();
  if (rows.some((row) => Number(row.dataset.id) === message.id)) return;

  const next = rows.find((row) => Number(row.dataset.id) > message.id);
  if (next) messageRow(message).insertBefore(next);
  else $("#messages").append(messageRow(message));
}

const scroller = $("#scroller")[0];
const isAtEnd = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
const scrollToEnd = () => (scroller.scrollTop = scroller.scrollHeight);

async function openChat(chat) {
  const thisLoad = ++loadNumber;
  if (current?.id !== chat.id) $("#text").val(""); // don't send a draft to the wrong person
  current = chat;

  $("#no-chat").prop("hidden", true);
  $("#open-chat").prop("hidden", false);
  $("#chat-app").addClass("chat-open");
  $("#chat-title").text(`@${chat.title}`);
  $("#messages").empty();
  $("#older").prop("hidden", true);
  markCurrentChat();

  try {
    const page = await client.messages(chat.id);
    if (thisLoad !== loadNumber) return; // the user opened another chat meanwhile
    page.messages.forEach(addMessage);
    $("#older").prop("hidden", !page.hasMore);
    scrollToEnd();
  } catch (error) {
    if (thisLoad === loadNumber) showError(error);
  }
}

$("#older").on("click", async () => {
  const thisLoad = loadNumber;
  const before = $("#messages").children().first().attr("data-id");
  $("#older").prop("disabled", true);
  try {
    const page = await client.messages(current.id, { before });
    if (thisLoad !== loadNumber) return;
    const oldHeight = scroller.scrollHeight;
    const oldTop = scroller.scrollTop;
    page.messages.forEach(addMessage);
    $("#older").prop("hidden", !page.hasMore);
    // keep the reader's place while rows appear above it
    scroller.scrollTop = oldTop + scroller.scrollHeight - oldHeight;
  } catch (error) {
    showError(error);
  } finally {
    $("#older").prop("disabled", false);
  }
});

$("#back").on("click", () => $("#chat-app").removeClass("chat-open"));
```

- `addMessage` can be called twice with the same message and nothing bad happens. That's very useful in Step 7, where a message can reach the page in two ways.
- `loadNumber` solves a common bug: you click chat A, then quickly chat B, and A's slow answer arrives last. Without the check, you would see A's messages under B's name.

### 5e. Sending

**Add at the end of** `chat/chat.js`:

```js
/* ---------- sending ---------- */

$("#send-form").on("submit", async (event) => {
  event.preventDefault();
  const text = $("#text").val().trim();
  if (!text || $("#send").prop("disabled")) return;

  const chat = current;
  const replyToId = replyTo?.id ?? null;

  // same message as the failed one? then use the same ID, so it's saved only once
  const isRetry =
    unsent?.chatId === chat.id && unsent.text === text && unsent.replyToId === replyToId;
  if (!isRetry) unsent = { chatId: chat.id, text, replyToId, clientId: crypto.randomUUID() };

  $("#send").prop("disabled", true);
  try {
    const message = await client.send(chat.id, unsent);
    unsent = null;
    $("#status").text(`You are @${me.username}`);

    if (current.id === chat.id) {
      if ($("#text").val().trim() === text) $("#text").val("");
      addMessage(message);
      scrollToEnd();
    }
    await loadChats();
  } catch (error) {
    showError(error); // the text stays in the box, so the user can try again
  } finally {
    $("#send").prop("disabled", false);
  }
});

// Enter sends, Shift+Enter makes a new line
$("#text").on("keydown", (event) => {
  // isComposing: the keyboard is still building a letter, for example in Vietnamese
  if (event.key !== "Enter" || event.shiftKey || event.originalEvent.isComposing) return;
  event.preventDefault();
  $("#send-form").trigger("submit");
});
```

**Check:** you need two accounts.

1. Reload `/chat/` and choose a username.
2. Open a **private window**, create a second account, and choose another username.
3. Type the first username there, press **Chat**, and send "Hello".
4. In the first window, **reload the page**. The chat is in the list. Open it and read "Hello".

DMs work. For now you must reload to see new messages. This is a good moment to commit.

---

## Step 6: Source labels, Reply and the filter

Each message already saves where it came from. Now we show it.

There are two different ideas here:

| | Question it answers | Example |
|---|---|---|
| **source** | Where was the sender when they pressed Send? | `chat` |
| **topic** | Which page does this message belong to? | `watch:34-br-pr-blends-1` |

They are usually the same. They differ for replies. Mai asks a question on a lesson page, and Luan answers from `/chat/`. The *source* of the answer is `chat`, but it *belongs to* the lesson. The server copies the topic from the question (look for `topic = parent.topic` in `src/chat.ts`). So a filter for that lesson shows the question **and** the answer.

### 6a. Show the label, the quote and the Reply button

**In** `chat/chat.js`, **find:**

```js
function messageRow(message) {
  return $("<li>", { class: "message", "data-id": message.id })
    .toggleClass("mine", message.senderId === me.id)
    .append(
      $("<p>", { text: message.text }),
      $("<div>", { class: "meta" }).append($("<span>", { text: formatDate(message.createdAt) })),
    );
}
```

**Replace with:**

```js
// 63 → "1:03"
const formatTime = (seconds) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

// "From Chat", or "From Chat, about 34. Br and Pr Blends part 1/5"
function sourceText(message) {
  let text = `From ${message.sourceTitle}`;
  if (message.time !== null) text += ` at ${formatTime(message.time)}`;
  if (message.topicTitle !== message.sourceTitle) text += `, about ${message.topicTitle}`;
  return text;
}

function messageRow(message) {
  const $meta = $("<div>", { class: "meta" }).append(
    $("<button>", { type: "button", text: sourceText(message), title: "Show only this topic" }).on(
      "click",
      () => openChat(current, { id: message.topic, title: message.topicTitle }),
    ),
  );

  if (message.source === "watch") {
    const lesson = new URLSearchParams({ playlist: message.playlist, slug: message.video });
    $meta.append($("<a>", { href: `/watch/?${lesson}`, text: "Open lesson" }));
  }

  $meta.append(
    $("<button>", { type: "button", text: "Reply" }).on("click", () => setReply(message)),
    $("<span>", { text: formatDate(message.createdAt) }),
  );

  const $row = $("<li>", { class: "message", "data-id": message.id });
  $row.toggleClass("mine", message.senderId === me.id);
  if (message.replyToId)
    $row.append($("<p>", { class: "quote", text: `@${message.replySender}: ${message.replyText}` }));
  return $row.append($("<p>", { text: message.text }), $meta);
}

function setReply(message) {
  replyTo = message;
  $("#reply-bar").prop("hidden", !message);
  if (!message) return;
  $("#reply-text").text(`Reply to @${message.sender}: ${message.text}`);
  $("#text").trigger("focus");
}

$("#cancel-reply").on("click", () => setReply(null));
$("#show-all").on("click", () => openChat(current));
```

### 6b. Load only one topic

**In** `chat/chat.js`, **find:**

```js
async function openChat(chat) {
  const thisLoad = ++loadNumber;
```

**Replace with:**

```js
// newTopic: { id, title } to filter, or nothing to show all messages
async function openChat(chat, newTopic = null) {
  const thisLoad = ++loadNumber;
  topic = newTopic;
  setReply(null);
  $("#filter-bar").prop("hidden", !topic);
  $("#filter-text").text(topic ? `Only messages about: ${topic.title}` : "");
```

**In** `chat/chat.js`, **find:**

```js
    const page = await client.messages(chat.id);
```

**Replace with:**

```js
    const page = await client.messages(chat.id, topic ? { topic: topic.id } : {});
```

**In** `chat/chat.js`, **find:**

```js
    const page = await client.messages(current.id, { before });
```

**Replace with:**

```js
    const page = await client.messages(current.id, topic ? { before, topic: topic.id } : { before });
```

### 6c. After sending

A normal message from this page has the topic `chat`. If you send one while you look at a lesson's messages, it would be saved but not visible, and that feels like a bug. So we go back to "Show all".

**In** `chat/chat.js`, **find:**

```js
      addMessage(message);
      scrollToEnd();
    }
    await loadChats();
```

**Replace with:**

```js
      if (replyTo?.id === replyToId) setReply(null);
      if (topic && message.topic !== topic.id) {
        openChat(chat); // our message isn't part of this filter, so show everything
      } else {
        addMessage(message);
        scrollToEnd();
      }
    }
    await loadChats();
```

**Check:** reload the page.

1. Every message shows "From Chat".
2. Press **Reply**, send an answer, and see the quote above it.
3. Click "From Chat". The filter bar appears. Press **Show all** and it goes away.

All messages say "Chat" for now, because no other page can send yet. The tests in Step 8 check the lesson part.

---

## Step 7: Real-time messages

Now the server will tell the page about new messages.

Normal requests can't do this: the browser asks, the server answers, and it's over. A **WebSocket** stays open, so the server can speak at any time.

But who holds the open connections? A Worker forgets everything after each request. A **Durable Object** doesn't. We give each user one, called `ChatUser`. Mai's object holds a WebSocket for each tab and phone that Mai has open.

### 7a. The Durable Object

**Create** `src/chat-user.ts`:

```ts
import { DurableObject } from 'cloudflare:workers'

const TICKET_LIFETIME = 30_000 // 30 seconds

// One of these exists for each user. It holds that user's open WebSockets.
export class ChatUser extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    // answer "ping" with "pong" without waking this object up
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  async createTicket() {
    // throw away old tickets that nobody used
    const tickets = await this.ctx.storage.list<number>({ prefix: 'ticket:' })
    const expired = [...tickets].filter(([, expires]) => expires < Date.now()).map(([key]) => key)
    await this.ctx.storage.delete(expired)

    const ticket = crypto.randomUUID()
    await this.ctx.storage.put(`ticket:${ticket}`, Date.now() + TICKET_LIFETIME)
    return ticket
  }

  // the browser wants to open a WebSocket
  async fetch(request: Request) {
    const key = `ticket:${new URL(request.url).searchParams.get('ticket')}`
    const expires = await this.ctx.storage.get<number>(key)
    await this.ctx.storage.delete(key) // a ticket works only once
    if (!expires || expires < Date.now()) return new Response('Bad ticket', { status: 403 })

    // a pair is like the two ends of a phone line: one for the browser, one for us
    const { 0: browserEnd, 1: ourEnd } = new WebSocketPair()
    this.ctx.acceptWebSocket(ourEnd)
    return new Response(null, { status: 101, webSocket: browserEnd })
  }

  // send a message to every tab this user has open
  async deliver(message: unknown) {
    const text = JSON.stringify(message)
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(text)
      } catch {
        // this tab is closing; it will get the message when it reconnects
      }
    }
  }

  // browsers send messages through the API, so we ignore anything that arrives here
  async webSocketMessage() {}

  async webSocketClose(socket: WebSocket) {
    socket.close()
  }
}
```

- `acceptWebSocket` lets the object **sleep** while the connections stay open. While it sleeps, you don't pay for its time.
- `101` is the code for "OK, let's switch to a WebSocket".

**In** `cloudflare.config.ts`, **find:**

```ts
import { bindings, defineConfig, defineWorker } from "cf/config";
```

**Replace with:**

```ts
import { bindings, defineConfig, defineWorker, exports } from "cf/config";
```

**In** `cloudflare.config.ts`, **find:**

```ts
    entrypoint,
    env: {
```

**Replace with:**

```ts
    entrypoint,
    exports: {
      ChatUser: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
```

### 7b. The ticket and the WebSocket route

The other routes read the login token from a header. Browsers can't add headers to a WebSocket. We could put the login token in the address, but addresses end up in logs, and that token is valid for an hour. A ticket works once and dies after 30 seconds, so a leaked one is useless.

**In** `src/chat.ts`, **find:**

```ts
import { env } from 'cloudflare:workers'
```

**Replace with:**

```ts
import { env, exports, waitUntil } from 'cloudflare:workers'
```

**In** `src/chat.ts`, **find:**

```ts
export default chat
```

**Replace with:**

```ts
// a ticket for opening the WebSocket: "<user ID>.<random part>"
chat.post('/ticket', async (c) => {
  const userId = c.get('userId')
  const ticket: string = await exports.ChatUser.getByName(userId).createTicket()
  return c.json({ user: userId, ticket })
})

export default chat
```

**In** `src/index.ts`, **find:**

```ts
export default app
```

**Replace with:**

```ts
// not under /api, because a WebSocket can't send the login header; it uses a ticket
app.get('/chat-ws', (c) => {
  const user = c.req.query('user')
  if (!user || c.req.header('Upgrade') !== 'websocket') return c.text('Expected a WebSocket', 426)
  return exports.ChatUser.getByName(user).fetch(c.req.raw)
})

export { ChatUser } from './chat-user'
export default app
```

**In** `src/index.ts`, **find:**

```ts
import { Hono } from 'hono'
```

**Replace with:**

```ts
import { exports } from 'cloudflare:workers'
import { Hono } from 'hono'
```

`getByName(user)` always gives the same object for the same user ID, anywhere in the world.

### 7c. Tell both people about a new message

**In** `src/chat.ts`, **find:**

```ts
  const message = toMessage(row)
  return c.json(message, 201)
```

**Replace with:**

```ts
  const message = toMessage(row)
  waitUntil(deliver(message)) // continues after we answer, so sending feels fast
  return c.json(message, 201)
```

**In** `src/chat.ts`, **find:**

```ts
const isSeconds = (value: unknown): value is number =>
```

**Replace with:**

```ts
// tell every member's open tabs, including the sender's other tabs
async function deliver(message: ReturnType<typeof toMessage>) {
  const { results } = await env.DB.prepare('SELECT user_id AS id FROM members WHERE chat_id = ?')
    .bind(message.chatId)
    .all<{ id: string }>()

  // allSettled: if one delivery fails, the others still happen
  await Promise.allSettled(results.map(({ id }) => exports.ChatUser.getByName(id).deliver(message)))
}

const isSeconds = (value: unknown): value is number =>
```

**Check:** `bun run typecheck` shows no errors.

### 7d. The browser's side

Opening a WebSocket is one line. Keeping it alive is the real work: laptops sleep, Wi-Fi drops, servers restart. Our plan:

1. If the connection closes, wait a little and try again. Wait longer each time, up to 30 seconds.
2. After every connect, ask the API: "what came after the last message I know?"
3. Every 25 seconds, say `ping`. If no `pong` comes back, the connection is dead, even if it looks open.

**In** `chat/chat-client.js`, **find:**

```js
// getSource says where the user is now, for example { page: "chat" }
export function createChatClient({ getSource }) {
  return {
```

**Replace with:**

```js
// getSource says where the user is now, for example { page: "chat" }
// onMessage(message) runs for each new message; the same one can come twice
// onConnection(isOnline) runs when the live connection opens or closes
export function createChatClient({ getSource, onMessage, onConnection }) {
  let socket = null; // the open WebSocket, or null
  let connecting = false;
  let tries = 0;
  let retryTimer;
  let pingTimer;
  let gotPong = true;
  let watched = null; // { chatId, lastId }: the open chat, and the last message we loaded

  async function connect() {
    if (socket || connecting) return;
    connecting = true;
    clearTimeout(retryTimer);
    try {
      const ticket = await api("/ticket", {});
      const url = `${location.origin.replace("http", "ws")}/chat-ws?${new URLSearchParams(ticket)}`;
      const newSocket = new WebSocket(url);
      newSocket.onopen = () => opened(newSocket);
      newSocket.onclose = () => closed(newSocket);
      newSocket.onmessage = ({ data }) => {
        if (data === "pong") gotPong = true;
        else onMessage(JSON.parse(data));
      };
    } catch (error) {
      console.warn("Chat could not connect", error);
      connecting = false;
      retryLater();
    }
  }

  function opened(newSocket) {
    socket = newSocket;
    connecting = false;
    tries = 0;
    gotPong = true;
    pingTimer = setInterval(checkAlive, 25_000);
    onConnection(true);
    catchUp();
  }

  function closed(oldSocket) {
    if (socket && socket !== oldSocket) return; // an old one that we already replaced
    if (!socket && !connecting) return; // we already know
    socket = null;
    connecting = false;
    clearInterval(pingTimer);
    onConnection(false);
    retryLater();
  }

  // 1, 2, 4... up to 30 seconds; the random part stops everyone from retrying together
  function retryLater() {
    const wait = Math.min(30_000, 1000 * 2 ** tries++);
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, wait * (0.5 + Math.random() / 2));
  }

  function checkAlive() {
    if (!gotPong) return reconnect();
    gotPong = false;
    socket.send("ping");
  }

  function reconnect() {
    const oldSocket = socket;
    if (!oldSocket) return;
    closed(oldSocket);
    oldSocket.close();
  }

  // get the messages that we missed in the open chat
  async function catchUp() {
    const chat = watched;
    if (!chat || chat.lastId === null) return;
    try {
      let page;
      do {
        page = await api(`/chats/${chat.chatId}/messages?after=${chat.lastId}`);
        if (chat !== watched) return; // the user opened another chat
        for (const message of page.messages) {
          chat.lastId = Math.max(chat.lastId, message.id);
          onMessage(message);
        }
      } while (page.hasMore);
    } catch (error) {
      console.warn("Chat could not catch up", error);
      reconnect(); // connecting again also tries this again
    }
  }

  // the newest messages of a chat; remembers the last one for catchUp
  async function openMessages(chatId) {
    const chat = (watched = { chatId, lastId: null });
    const wasOnline = !!socket;
    const page = await api(`/chats/${chatId}/messages`);
    chat.lastId = page.messages.at(-1)?.id ?? 0;
    if (!wasOnline && socket) catchUp(); // we connected while this was loading
    return page;
  }

  // the browser tells us when the internet goes away or comes back
  window.addEventListener("offline", reconnect);
  window.addEventListener("online", () => {
    tries = 0;
    connect();
  });

  return {
    connect,
```

`catchUp` uses `lastId`, the last message we **loaded from the API**, and not the last one the WebSocket gave us. Live messages can arrive in the wrong order: if number 8 arrives and the connection drops before number 7, "give me everything after 8" would lose number 7 forever. This way we may get some messages twice, but `addMessage` ignores those.

**In** `chat/chat-client.js`, **find:**

```js
    messages: (chatId, options = {}) =>
      api(`/chats/${chatId}/messages?${new URLSearchParams(options)}`),
```

**Replace with:**

```js
    messages: (chatId, options = {}) =>
      options.before || options.topic
        ? api(`/chats/${chatId}/messages?${new URLSearchParams(options)}`)
        : openMessages(chatId),
```

### 7e. Use it on the page

**In** `chat/chat.js`, **find:**

```js
const client = createChatClient({ getSource: () => ({ page: "chat" }) });
```

**Replace with:**

```js
let listTimer;

const client = createChatClient({
  getSource: () => ({ page: "chat" }),

  onMessage(message) {
    const isVisible = message.chatId === current?.id && (!topic || message.topic === topic.id);
    if (isVisible) {
      const wasAtEnd = isAtEnd();
      addMessage(message);
      if (wasAtEnd) scrollToEnd(); // don't move someone who is reading old messages
    }
    refreshChatsSoon();
  },

  onConnection(isOnline) {
    $("#connection").text(isOnline ? "● Online" : "○ Connecting...");
    if (isOnline) refreshChatsSoon();
  },
});

// many messages can arrive together; load the list once for all of them
function refreshChatsSoon() {
  clearTimeout(listTimer);
  listTimer = setTimeout(() => loadChats().catch(console.error), 200);
}
```

**In** `chat/chat.js`, **find:**

```js
  await loadChats();
}

onAuthStateChanged
```

**Replace with:**

```js
  client.connect();
  await loadChats();
}

onAuthStateChanged
```

**Check:** stop `bun run dev` with Ctrl+C and start it again, because we changed `cloudflare.config.ts`. Then put your two windows side by side.

1. Both say "● Online".
2. Send a message in one. It appears in the other **without a reload**.
3. In one window, open the developer tools (F12), go to **Network**, and change "No throttling" to **Offline**. It says "○ Connecting...".
4. Send two messages from the other window.
5. Set it back to "No throttling". Both messages appear.

You built real-time chat. Commit!

---

## Step 8: Test the routes

These tests check the rules that you can't easily see on the page, such as "a stranger can't read my chat".

Your tests run outside Cloudflare, so `test/cloudflare-workers.ts` pretends to be Cloudflare. It needs to pretend a bit more.

**In** `test/cloudflare-workers.ts`, **find:**

```ts
export const env = { FIREBASE_PROJECT_ID: 'test-project' }
```

**Replace with:**

```ts
export const env = { FIREBASE_PROJECT_ID: 'test-project' }

export class DurableObject {}

// instead of sending through WebSockets, remember what was sent to whom
export const delivered: { to: string; message: any }[] = []

export const exports = {
  ChatUser: {
    getByName: (to: string) => ({
      createTicket: async () => 'test-ticket',
      deliver: async (message: any) => void delivered.push({ to, message }),
    }),
  },
}

export const waitUntil = (_promise: Promise<unknown>) => {}
```

**Create** `test/chat.test.ts`:

```ts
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
  ;(env as any).DB = db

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
    expect((await call('id-mai', '/chats')).body).toEqual([{ id: dm, title: 'luan', lastText: 'Hello' }])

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
    for (let i = 0; i < 55; i++)
      ids.push((await call('id-john', `/chats/${chat}/messages`, message(`Number ${i}`))).body.id)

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
```

**Run:**

```txt
bun run typecheck
bun run test
bun run build
```

**Check:** every test in `chat.test.ts` passes, and the build finishes without errors.

> `test/library.test.ts` may fail with `34-br-pr-blends-2`. That isn't about chat: this video has no transcript file in `src/data/transcripts/`.

---

## Step 9: The final check

Use a normal window and a private window, with two accounts.

- [x] A new account must choose a username before it can chat.
- [x] A username that's already taken shows an error.
- [x] A username that doesn't exist shows "Nobody has this username".
- [x] A message appears in the other window without a reload.
- [x] A reply shows the quoted message.
- [x] Clicking "From Chat" filters, and **Show all** shows everything.
- [x] Send `<b>hi</b>`. You see exactly those letters, not bold text.
- [x] Set one window to Offline, send from the other, and go back online. The message arrives.
- [x] Open the chat in two tabs of the same account. Both tabs show new messages.
- [x] Make the window narrow, like a phone. You see one column, and **← Chats** goes back.
- [x] Log out and open `/chat/`. You go to the sign-in form, and return to the chat after signing in.

---

## Follow one message through the code

Mai writes "What does he say?" and presses Enter. Open the files and follow along:

1. `chat/chat.js`, `#send-form` "submit": makes a `clientId` and calls `client.send`.
2. `chat/chat-client.js`, `send`: adds the source and the login token, and sends a `POST`.
3. `src/index.ts`: the address starts with `/api/`, so `requireAuth` runs first.
4. `src/auth.ts`, `requireAuth`: checks the token and stores Mai's user ID.
5. `src/chat.ts`, `chat.post('/chats/:id/messages')`: is Mai a member? Is the text OK? Which topic? Then it **saves** the message.
6. `src/chat.ts`, `deliver`: finds the members and calls the `ChatUser` object of each one.
7. `src/chat-user.ts`, `deliver`: sends the message through each open WebSocket.
8. `chat/chat-client.js`, `onmessage`: Luan's browser receives it and calls `onMessage`.
9. `chat/chat.js`, `onMessage` → `addMessage` → `messageRow`: draws it.

When something breaks, walk this list and find the first step that didn't happen. The **Network** tab (F12) shows steps 2 and 8. A `console.log` shows the others: server logs appear in the terminal of `bun run dev`.

---

## Common problems

| You see | Probably | Do this |
|---|---|---|
| "Something went wrong" and the terminal says `no such table: users` | The tables don't exist | `bun run db:local` |
| `Cannot find package 'miniflare'` | Packages aren't installed | `bun install` |
| Always "Connecting...", but sending works | The server started before you changed `cloudflare.config.ts` | Restart `bun run dev` |
| `/chat/` shows "Loading..." forever | An error in the JavaScript | F12 → Console |
| Messages only appear after a reload | `client.connect()` is missing (Step 7e) | Check `startChatting` |
| "Please log in" | You are signed out, or the token isn't sent | Sign in again; check `api()` |
| "Unknown source" | A lesson that isn't in `library.json`, or not in that playlist | Check both slugs |

**Look inside your local database.** Save this as a file, for example `look.mjs`, and run `node look.mjs`. Stop `bun run dev` first.

It's the same start as `scripts/migrate-local.mjs`, so copy that file and replace everything between `const db = ...` and `} finally {` with:

```js
  const { results } = await db.prepare('SELECT * FROM messages ORDER BY id DESC LIMIT 20').all()
  console.table(results)
```

**Start again with an empty database.** This deletes **all** local data of this project, not only the chat. Stop `bun run dev`, delete the folder `.cloudflare/state`, and run `bun run db:local`.

---

## Where to change things later

First ask: is it about **saving**, **telling**, or **drawing**? That tells you the file.

| You want to change | File |
|---|---|
| What is saved | a new file in `migrations/`, then `src/chat.ts` |
| Rules, such as who may do what | `src/chat.ts` |
| How messages are delivered | `src/chat-user.ts` and `deliver` in `src/chat.ts` |
| Connecting, reconnecting, catching up | `chat/chat-client.js` |
| The look and the clicks | `chat/index.html`, `chat/chat.js` |

These are maps, not full instructions. Each one is a project of its own.

### A small chat on the homepage and the watch page

The server needs **no changes**. In the page's own JavaScript:

```txt
import { createChatClient } from "/chat/chat-client.js";

const client = createChatClient({
  getSource: () => ({
    page: "watch",
    playlist,
    video: currentItem.slug,
    time: video.currentTime,
  }),
  onMessage(message) { /* draw it in your small box */ },
  onConnection() {},
});
```

- On the homepage, `getSource` returns `{ page: "home" }`.
- For a **This page / All messages** switch, use `client.messages(chatId, { topic })` with the topic `home`, or `watch:` plus the video slug. Hide live messages with another `topic`, like `isVisible` does in `chat.js`.
- Call `client.messages(chatId)` without a topic once when you open a chat. That's how the client knows where to start after a reconnect.
- **When the user switches lessons**, load the messages of the new topic.
- **Watch page:** decide what happens in transcript focus mode. Press Esc to close the chat first, and only then leave focus mode. The chat isn't visible while the video is in fullscreen.
- To open a lesson at the right moment, add a `t` to the "Open lesson" link, and make `watch.js` read it.

### Groups

- **Save:** the tables are ready: `chats.kind` can be `'group'`, and `members` can have many rows. Add a migration with `title` and perhaps an owner.
- **Rules:** new routes to create a group, add people and leave. `isMember` already protects groups.
- **Careful:** `GET /chats` has `chats.kind = 'dm'` and joins the *other* member. For a group, that gives one row per person. Write a second query for groups.
- **Tell:** `deliver` already loops over all members.
- **Draw:** show `message.sender` above each message.

### Notifications when the page is closed (web push)

- **Save:** a table with each browser's push subscription.
- **Tell:** make `ChatUser.deliver` return how many WebSockets it used. If it's 0, send a push from `deliver` in `src/chat.ts`.
- **Draw:** a service worker file that shows the notification, and a button that asks for permission.
- On iPhone, it only works after the user adds your site to the Home Screen.

### Unread counts

- **Save:** a `last_read_id` column in `members`.
- **Rules:** a route that sets it. In `GET /chats`, count the messages with a bigger ID.
- **Draw:** a number in `loadChats`. Call the new route when the user opens a chat.

### "Mai is typing..."

- Don't save it. It's only interesting for a few seconds.
- **Tell:** a new route that checks `isMember` and delivers `{ type: "typing", chatId }`. Today, everything that arrives is a message, so first add a `type` to every delivery and check it in `chat-client.js`.

### Photos

- Put the file in **R2** (Cloudflare's file storage), and only its name in `messages`.
- Check the size and type on the server, and check `isMember` before you show a photo.

---

## Before you deploy

**Don't deploy the chat yet.** It works on your computer, but these are still open:

1. **A real database.** Create it with `cf d1 create`, put its ID in `cloudflare.config.ts`, and run `cf d1 migrations apply` with that ID, *without* `--local`. After you add an ID to the config, the app also uses a *different, empty* local database. From then on, create local tables with `bunx cf d1 migrations apply <ID> --local` instead of `bun run db:local`.
2. **Limits.** One user can send thousands of messages per minute now. Add a rate limit.
3. **Block and report.** Anyone who knows a username can write to that person.
4. **Deleting.** People may ask you to delete their messages or account.
5. **Privacy text.** Tell users that messages are saved, that you as the owner could read them in the database, and that each message shows the page it was sent from.
