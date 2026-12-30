# How to build: a rate limit and blocking

Your chat works, but it trusts everyone. Now you will add two protections:

- **Rate limit:** one person can send at most 30 messages per minute, and start at most 20 new chats per day.
- **Block:** press **Block** in a chat, and that person can't write to you anymore.

```
┌──────────────────────────────────┐
│ @mai                   [Unblock] │
├──────────────────────────────────┤
│ Hello!                           │
│ From Chat  Reply  10:42          │
├──────────────────────────────────┤
│ You blocked this person. You     │
│ can't write to each other.       │
└──────────────────────────────────┘
```

This guide continues from [chat-dm.md](chat-dm.md). Finish that one first.

## The main idea

The browser can't protect anyone. A bad person can skip your page and call the server directly. So **the server makes every decision**, and the page only shows the result.

When someone sends a message, the server now asks:

```
Is this person in the chat?   no ──▶ 404
        │ yes
Did one of them block the     yes ─▶ 403
other?
        │ no
Is the message OK?            no ──▶ 400
        │ yes
Fewer than 30 messages in     no ──▶ 429
the last minute?
        │ yes
      save it
```

Those numbers are HTTP status codes. **403** means "you may not do this". **429** means "too many requests".

### How blocking works

- **It stops both directions.** If you block Mai, you can't write to her either, until you unblock her.
- **Old messages stay.** Both of you can still read them.
- **Mai isn't told that you blocked her.** If she writes, she sees "You can't send messages to this person". She may guess why.

### The files

| File | Change |
|---|---|
| `migrations/0002_chat_safety.sql` | new: the `blocks` table, one column and two indexes |
| `src/chat.ts` | the limits, the block check and the block route |
| `chat/chat-client.js` | one new function |
| `chat/index.html`, `chat/chat.js` | the Block button and the notice |
| `test/chat.test.ts` | new tests |

## Before you start

1. **Commit your work.**
2. Run `bun run test`. You should see **62 passed and 1 failed**. The failure is the missing transcript for `34-br-pr-blends-2`. It isn't about chat.

The steps work as before: **Create**, **Add at the end of**, and **Find / Replace with**. Each step ends with a **Check** and is a good place to commit.

---

## Step 1: Change the database

**Create** `migrations/0002_chat_safety.sql`:

```sql
CREATE TABLE blocks (
  blocker_id TEXT NOT NULL REFERENCES users(id),   -- who pressed Block
  blocked_id TEXT NOT NULL REFERENCES users(id),   -- who can't write anymore
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);

-- who started the chat, so we can count new chats per person
ALTER TABLE chats ADD COLUMN created_by TEXT REFERENCES users(id);

-- these make counting fast
CREATE INDEX chats_by_creator ON chats (created_by, created_at);
CREATE INDEX messages_by_sender ON messages (sender_id, created_at);
```

Why a new file? `0001_chat.sql` already ran, and each migration file runs **only once**. If you changed the old file, nothing would happen. To change a database, always add a new file with the next number.

`ALTER TABLE` adds a column to a table that already has data. Your old chats stay, with an empty `created_by`, so they don't count toward the limit.

Stop `bun run dev` with Ctrl+C if it's running.

**Run:**

```txt
bun run db:local
```

**Check:** you see `0001_chat.sql: already done` and `0002_chat_safety.sql: created`.

---

## Step 2: The rate limit

### 2a. The numbers

**In** `src/chat.ts`, **find:**

```ts
const MAX_LENGTH = 4000
```

**Replace with:**

```ts
const MAX_LENGTH = 4000

// rate limits for each user
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const MESSAGES_PER_MINUTE = 30
const NEW_CHATS_PER_DAY = 20
```

Thirty messages is one every two seconds, for a whole minute. Normal people never notice it. To change a limit later, change its number here.

### 2b. Limit messages

**In** `src/chat.ts`, **find:**

```ts
    // a retry has the same client_id, so it does nothing here
```

**Replace with:**

```ts
    // saves nothing if this is a retry (same client_id) or if the user is over the limit
```

**In** `src/chat.ts`, **find:**

```ts
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
```

**Replace with:**

```ts
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM messages WHERE sender_id = ? AND created_at > ?) < ?
```

**In** `src/chat.ts`, **find:**

```ts
            source.page, source.playlist, source.video, source.time, replyToId, topic,
```

**Replace with:**

```ts
            source.page, source.playlist, source.video, source.time, replyToId, topic,
            userId, Date.now() - MINUTE, MESSAGES_PER_MINUTE,
```

The three new values fill the three new `?` marks, in the same order. In words: "save this message **only if** this user sent fewer than 30 messages in the last minute".

Why not count first and save after, in two commands? Someone could send 100 messages at the same moment. All 100 would count before any was saved, see "0 messages", and get through. With one command, the database counts and saves together, one message at a time.

Now the answer. The code reads the message back after saving. If it finds nothing, the limit stopped it.

**In** `src/chat.ts`, **find:**

```ts
        `${SELECT_MESSAGES} WHERE m.sender_id = ? AND m.client_id = ? AND m.chat_id = ?`,
```

**Replace with:**

```ts
        `${SELECT_MESSAGES} WHERE m.sender_id = ? AND m.client_id = ?`,
```

**In** `src/chat.ts`, **find:**

```ts
        .bind(userId, clientId, chatId)
```

**Replace with:**

```ts
        .bind(userId, clientId)
```

**In** `src/chat.ts`, **find:**

```ts
    if (!row) return c.json({ error: 'This client ID was already used' }, 409)
```

**Replace with:**

```ts
    if (!row) return c.json({ error: "You're sending too fast. Wait a minute and try again" }, 429)
    if (row.chatId !== chatId) return c.json({ error: 'This client ID was already used' }, 409)
```

The page needs no change. It already shows the server's error and keeps the text in the box, so nothing you typed is lost.

### 2c. Limit new chats

The message limit doesn't stop someone from writing one message each to 1,000 strangers. This does.

**In** `src/chat.ts`, **find:**

```ts
            "INSERT INTO chats (kind, dm_key, created_at) VALUES ('dm', ?, ?) ON CONFLICT DO NOTHING",
        ).bind(key, Date.now()),
```

**Replace with:**

```ts
            `INSERT INTO chats (kind, dm_key, created_at, created_by)
     SELECT 'dm', ?, ?, ?
     WHERE (SELECT COUNT(*) FROM chats WHERE created_by = ? AND created_at > ?) < ?
     ON CONFLICT DO NOTHING`,
        ).bind(key, Date.now(), me.id, me.id, Date.now() - DAY, NEW_CHATS_PER_DAY),
```

**In** `src/chat.ts`, **find:**

```ts
    return c.json({ id, title: other.username })
```

**Replace with:**

```ts
    if (id === null) return c.json({ error: 'You started too many new chats today. Try again tomorrow' }, 429)
    return c.json({ id, title: other.username })
```

It's the same trick. Opening a chat that **already exists** always works, because the code finds it even when nothing new was saved.

### 2d. Test it

One old test sends 55 messages in a row, so your new limit stops it. It needs a way to make time pass.

**In** `test/chat.test.ts`, **find:**

```ts
let dm: number // the chat of luan and mai
```

**Replace with:**

```ts
let dm: number // the chat of luan and mai

// pretend that a minute passed: make every message one minute older
const waitAMinute = () =>
    (env as any).DB.prepare('UPDATE messages SET created_at = created_at - 60000').run()
```

**In** `test/chat.test.ts`, **find:**

```ts
        for (let i = 0; i < 55; i++)
            ids.push((await call('id-john', `/chats/${chat}/messages`, message(`Number ${i}`))).body.id)
```

**Replace with:**

```ts
        for (let i = 0; i < 55; i++) {
            if (i % 25 === 0) await waitAMinute() // stay under the rate limit
            ids.push((await call('id-john', `/chats/${chat}/messages`, message(`Number ${i}`))).body.id)
        }
```

**Add at the end of** `test/chat.test.ts`:

```ts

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
```

**Run:**

```txt
bun run typecheck
bun run test
```

**Check:** you see **65 passed and 1 failed** (the same missing transcript).

To see it yourself, change `MESSAGES_PER_MINUTE` to `3`, start `bun run dev`, and send four messages quickly. The fourth stays in the box, and the top of the page says "You're sending too fast". **Change it back to `30`.**

---

## Step 3: Blocking on the server

### 3a. Who blocked whom?

**In** `src/chat.ts`, **find:**

```ts
type MessageRow = {
```

**Replace with:**

```ts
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
```

The browser sends only the chat's number, never "I am Luan". The server knows who is calling from the login, so nobody can block or unblock **for someone else**.

The code checks `kind = 'dm'` because you may add groups later. Blocking one person shouldn't stop a whole group.

### 3b. Refuse messages

**In** `src/chat.ts`, **find:**

```ts
    const body = await readBody(c.req.raw)
    const text = typeof body?.text === 'string' ? body.text.trim() : ''
```

**Replace with:**

```ts
    const blocks = await findBlocks(chatId, userId)
    if (blocks.byMe) return c.json({ error: 'You blocked this person. Unblock them to write' }, 403)
    if (blocks.byOther) return c.json({ error: "You can't send messages to this person" }, 403)

    const body = await readBody(c.req.raw)
    const text = typeof body?.text === 'string' ? body.text.trim() : ''
```

### 3c. Tell the page

When you open a chat, the page must know if **you** blocked the other person.

**In** `src/chat.ts`, **find:**

```ts
    return c.json({ messages: page.map(toMessage), hasMore })
```

**Replace with:**

```ts
    const { byMe } = await findBlocks(chatId, c.get('userId'))
    return c.json({ messages: page.map(toMessage), hasMore, blocked: byMe })
```

We send only `byMe`. If we also sent `byOther`, anyone could open the developer tools and see who blocked them.

### 3d. Test it

**Add at the end of** `test/chat.test.ts`:

```ts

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
```

**Run:**

```txt
bun run typecheck
bun run test
```

**Check:** you see **71 passed and 1 failed** (the same missing transcript).

---

## Step 4: The Block button

### 4a. The HTML and CSS

**In** `chat/index.html`, **find:**

```html
                    <h2 id="chat-title"></h2>
```

**Replace with:**

```html
                    <h2 id="chat-title"></h2>
                    <button type="button" id="block">Block</button>
```

**In** `chat/index.html`, **find:**

```html
                <form id="send-form">
```

**Replace with:**

```html
                <p id="blocked-note" hidden>You blocked this person. You can't write to each other.</p>

                <form id="send-form">
```

**In** `chat/index.html`, **find:**

```css
        .bar h2 {
            margin: 0;
```

**Replace with:**

```css
        #blocked-note {
            margin: 0;
            padding: 16px;
            border-top: 1px solid var(--ffcom-border);
            color: var(--ffcom-text-muted);
        }

        .bar h2 {
            flex: 1; /* pushes the Block button to the right */
            margin: 0;
```

### 4b. Talk to the server

**In** `chat/chat-client.js`, **find:**

```js
    openDm: (username) => api("/dms", { username }),
```

**Replace with:**

```js
    openDm: (username) => api("/dms", { username }),
    setBlocked: (chatId, blocked) => api(`/chats/${chatId}/block`, { blocked }),
```

It's in `chat-client.js`, so the small chat on your other pages can use it later.

### 4c. Make the button work

**In** `chat/chat.js`, **find:**

```js
$("#back").on("click", () => $("#chat-app").removeClass("chat-open"));
```

**Replace with:**

```js
$("#back").on("click", () => $("#chat-app").removeClass("chat-open"));

/* ---------- blocking ---------- */

let isBlocked = false; // did I block the person in the open chat?

// show the message box, or the note that says why it's gone
function showBlocked(blocked) {
    isBlocked = blocked;
    $("#block").text(blocked ? "Unblock" : "Block");
    $("#blocked-note").prop("hidden", !blocked);
    $("#send-form").prop("hidden", blocked);
}

$("#block").on("click", async () => {
    const chat = current;
    const block = !isBlocked;
    if (block && !confirm(`Block @${chat.title}? You won't be able to write to each other.`)) return;

    $("#block").prop("disabled", true);
    try {
        const { blocked } = await client.setBlocked(chat.id, block);
        $("#status").text(`You are @${me.username}`); // remove an old error
        if (current.id === chat.id) showBlocked(blocked); // the user may have opened another chat
    } catch (error) {
        showError(error);
    } finally {
        $("#block").prop("disabled", false);
    }
});
```

Now show the right state each time a chat opens.

**In** `chat/chat.js`, **find:**

```js
    $("#chat-title").text(`@${chat.title}`);
```

**Replace with:**

```js
    $("#chat-title").text(`@${chat.title}`);
    $("#block").prop("hidden", true); // until we know if this person is blocked
```

**In** `chat/chat.js`, **find:**

```js
        page.messages.forEach(addMessage);
        $("#older").prop("hidden", !page.hasMore);
        scrollToEnd();
```

**Replace with:**

```js
        page.messages.forEach(addMessage);
        $("#older").prop("hidden", !page.hasMore);
        showBlocked(page.blocked);
        $("#block").prop("hidden", false);
        scrollToEnd();
```

Hiding the message box is only for comfort. The real protection is the check in Step 3b.

**Run:**

```txt
bun run build
```

**Check:** the build finishes without errors. Then go to Step 5.

---

## Step 5: The final check

Start `bun run dev` and use two windows with two accounts, such as Luan and Mai.

- [x] Luan opens the chat with Mai and presses **Block**. The browser asks you to confirm.
- [x] The message box disappears, a note takes its place, and the button says **Unblock**.
- [x] Mai sends a message. She sees "You can't send messages to this person", and Luan gets nothing.
- [x] Mai's text is still in her box.
- [x] Luan reloads the page and opens the chat. It's still blocked.
- [ ] Luan opens a chat with someone else. The message box is there.
- [x] Luan presses **Unblock**. Mai sends again, and the message arrives without a reload.
- [x] Make the window narrow, like a phone. The Block button still fits.

---

## Common problems

| Problem | Fix |
|---|---|
| "Something went wrong" and the terminal says `no such table: blocks` or `no such column: created_by` | You skipped `bun run db:local` in Step 1. Stop the server, run it, and start again |
| `db:local` doesn't show `0002_chat_safety.sql` | The file must be in `migrations/`, and its name must end with `.sql` |
| The test "loads older and newer pages" fails | You skipped the changes to the old test in Step 2d |
| You always get "You're sending too fast" | Look for `MESSAGES_PER_MINUTE = 3` from your experiment, and change it back to `30` |
| The Block button never appears | Loading the chat failed. Look at the top of the page and in the terminal |

## What this doesn't stop

- **Many accounts.** A blocked person can make a new account and write again. The limits also count each account separately.
- **Other requests.** Only sending and starting chats are limited. Someone can still load pages or look up usernames very often. When you're online, Cloudflare's own rate limiting rules can cover this.
- **Bad behavior you don't know about.** There is no **Report** button yet. Before you open the chat to strangers, give people at least an email address to write to.

Deleting messages and a privacy text are also still open. See "Before you deploy" in [chat-dm.md](chat-dm.md).

## Where to change things later

| To change | Look at |
|---|---|
| The limits | the numbers at the top of `src/chat.ts` |
| What blocking does | `findBlocks` in `src/chat.ts`, and where it's used |
| How it looks | `showBlocked` in `chat/chat.js`, and `#blocked-note` in `chat/index.html` |
| A list of everyone you blocked | a new route that reads the `blocks` table |
| Limits for groups | messages in groups already count. New groups need `created_by` when you create them |
