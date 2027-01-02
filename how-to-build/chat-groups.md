# Group chats, phase 1: create a group and write in it

After this guide, you can:

- Create a group with a name, and add people by username.
- Write in it from the full chat, from a lesson and from the homepage.
- See who wrote each message, and who is in the group.
- Get notifications with the name of the group.

Everything you built before works in groups too: lessons and times, Reply, edit, delete and unread numbers.

**Phase 2** gets its own guide: add and remove people later, leave a group, and mute it.

## The main idea

### A DM is already a small group

From the first guide, a chat was never "Luan and Mai". It was a **chat** with a list of **members**:

| `chats` | | `members` | |
|---|---|---|---|
| id | kind | chat_id | user_id |
| 5 | dm | 5 | Luan |
| | | 5 | Mai |
| 9 | **group** | 9 | Luan |
| | | 9 | Mai |
| | | 9 | **John** |

So most of the code doesn't care if there are two members or ten. Saving a message, showing it live, counting unread messages and sending notifications all say "for every member". That's why this guide is shorter than you might expect.

### What is different in a group?

| | DM | Group |
|---|---|---|
| Name | The other person | A name that you choose |
| Two people can have | Only one | As many as they want |
| Who wrote this? | Clear from the side | The name is above the message |
| Block button | Yes | No |
| Notification | "@mai" | "👥 Unit 34" and "New message from @mai" |

### Three rules

1. **At most 20 people.** Each message goes to every member, so a very big group would be slow.
2. **You can't add someone if one of you blocked the other.** Otherwise a group would be a way around a block.
3. **Blocking is only for DMs.** If another person puts both of you in one group, you see each other's messages there.

### Pressing Create twice

If the internet is slow, you might press **Create** again. You don't want two groups. So the browser makes a random ID for the new group, and sends the same ID when it tries again. The database accepts each ID only once. Messages already work like this.

### The files

| File | What changes |
|---|---|
| `migrations/0006_chat_groups.sql` | New: a name and an ID for groups |
| `src/chat.ts` | Create a group, list its members, show groups in the list |
| `src/push.ts` | The group's name in the notification |
| `test/chat.test.ts` | New tests |
| `chat/chat-client.js` | Two new API calls, and the name of a chat |
| `chat/index.html`, `chat/chat.js` | The form, the members, and the names |
| `chat/small-chat.css`, `chat/small-chat.js` | Groups in the small chat |

## Before you start

- Finish `chat-edit.md` first, and commit your work.
- In each step: find the first block, and replace it with the second one. Select the "find" block to its last line, so no old lines stay behind.

---

## Step 1: The database

**Create** `migrations/0006_chat_groups.sql`:

```sql
-- the name of a group; empty for a DM
ALTER TABLE chats ADD COLUMN title TEXT;

-- made by the browser, so a retry doesn't create the group twice
ALTER TABLE chats ADD COLUMN client_id TEXT;

CREATE UNIQUE INDEX chats_by_client ON chats (created_by, client_id);
```

DMs have no `client_id`. That's fine, because a unique index ignores empty values.

Stop `bun run dev` if it's running, then run:

```txt
bun run db:local
```

**Check:** the last line says `0006_chat_groups.sql: created`.

---

## Step 2: The server

### 2a. Create a group

**In** `src/chat.ts`, **find:**

```ts
const NEW_CHATS_PER_DAY = 20
```

**Replace with:**

```ts
const NEW_CHATS_PER_DAY = 20

const MAX_MEMBERS = 20 // in a group, with you
const MAX_TITLE = 50
```

**In** `src/chat.ts`, **find:**

```ts
// every route about one chat must ask this first
```

**Replace with:**

```ts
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
```

- **`marks`** writes only question marks into the SQL, never the names themselves. So nobody can smuggle SQL in through a username.
- **A new group counts as a new chat**, so the limit of 20 per day includes both.

### 2b. Who is in the group?

**In** `src/chat.ts`, **find:**

```ts
// did one of the two people in this DM block the other? both can be true
```

**Replace with:**

```ts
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
```

### 2c. Groups in the chat list

The old query looked for "the other person". A group has many, so it would appear many times. Now we look for the other person only in DMs.

**In** `src/chat.ts`, **find:**

```ts
        `SELECT chats.id, users.username AS title, last.body AS lastText,
```

**Replace with:**

```ts
        `SELECT chats.id, chats.kind, COALESCE(chats.title, users.username) AS title,
       last.body AS lastText, writer.username AS lastSender,
```

**In** `src/chat.ts`, **find:**

```ts
     JOIN members AS other ON other.chat_id = chats.id AND other.user_id <> mine.user_id
     JOIN users ON users.id = other.user_id
```

**Replace with:**

```ts
     LEFT JOIN members AS other
       ON other.chat_id = chats.id AND other.user_id <> mine.user_id AND chats.kind = 'dm'
     LEFT JOIN users ON users.id = other.user_id
```

**In** `src/chat.ts`, **find:**

```ts
     WHERE mine.user_id = ? AND chats.kind = 'dm'
```

**Replace with:**

```ts
     LEFT JOIN users AS writer ON writer.id = last.sender_id
     WHERE mine.user_id = ?
```

- **`LEFT JOIN`** means "add it if it's there". A plain `JOIN` would drop every group, because a group has no "other person".
- **`COALESCE`** takes the first value that isn't empty: the group's name, or else the username.

### 2d. Each message knows its group

**In** `src/chat.ts`, **find:**

```ts
type MessageRow = {
    id: number
    chatId: number
```

**Replace with:**

```ts
type MessageRow = {
    id: number
    chatId: number
    chatTitle: string | null // the group's name, or null in a DM
```

**In** `src/chat.ts`, **find:**

```ts
  SELECT m.id, m.chat_id AS chatId, m.sender_id AS senderId, users.username AS sender,
```

**Replace with:**

```ts
  SELECT m.id, m.chat_id AS chatId, chats.title AS chatTitle, m.sender_id AS senderId, users.username AS sender,
```

**In** `src/chat.ts`, **find:**

```ts
  JOIN users ON users.id = m.sender_id
```

**Replace with:**

```ts
  JOIN chats ON chats.id = m.chat_id
  JOIN users ON users.id = m.sender_id
```

### 2e. The notification

**In** `src/push.ts`, **find:**

```ts
    chatId: number
    senderId: string
```

**Replace with:**

```ts
    chatId: number
    chatTitle: string | null // the group's name, or null in a DM
    senderId: string
```

**In** `src/push.ts`, **find:**

```ts
                title: `@${message.sender}`,
                body: device.unread === 1 ? 'New message' : `${device.unread > 99 ? '99+' : device.unread} new messages`,
```

**Replace with:**

```ts
                title: message.chatTitle ? `👥 ${message.chatTitle}` : `@${message.sender}`,
                body:
                    device.unread > 1
                        ? `${device.unread > 99 ? '99+' : device.unread} new messages`
                        : message.chatTitle
                          ? `New message from @${message.sender}`
                          : 'New message',
```

### 2f. Test it

One old test checks the chat list exactly, so it needs the two new fields.

**In** `test/chat.test.ts`, **find:**

```ts
            { id: dm, title: 'luan', lastText: 'Hello', unread: 1 },
```

**Replace with:**

```ts
            { id: dm, kind: 'dm', title: 'luan', lastText: 'Hello', lastSender: 'luan', unread: 1 },
```

Now the new tests.

**In** `test/chat.test.ts`, **find:**

```ts
describe('push notifications', () => {
```

**Replace with:**

```ts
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
```

**In** `test/chat.test.ts`, **find:**

```ts
    it('opens the page that the message is about', async () => {
```

**Replace with:**

```ts
    it('shows the name of the group', async () => {
        const data = { title: 'Friends', usernames: ['uma'], clientId: 'push-group-id' }
        const group = (await call('id-tom', '/groups', data)).body.id
        await call('id-tom', `/chats/${group}/messages`, message('Secret text'))
        await wait(250)
        expect(pushes.map((push) => push.to)).toEqual([url('uma-phone')])
        expect(await open(pushes[0])).toMatchObject({ title: '👥 Friends', body: 'New message from @tom' })
    })

    it('opens the page that the message is about', async () => {
```

**Check:** run

```txt
bun run typecheck
bun run test
```

`typecheck` shows no errors, and the tests say **126 passed and 1 failed**. The failed one is the old missing transcript.

This is a good moment to commit.

---

## Step 3: What both chats share

**In** `chat/chat-client.js`, **find:**

```js
// the higher number is the newer copy of a message; deleted always wins
```

**Replace with:**

```js
// "👥 Unit 34" for a group, "@mai" for a person
export const chatName = (chat) => (chat.kind === "group" ? `👥 ${chat.title}` : `@${chat.title}`);

// the higher number is the newer copy of a message; deleted always wins
```

**In** `chat/chat-client.js`, **find:**

```js
    openDm: (username) => api("/dms", { username }),
```

**Replace with:**

```js
    openDm: (username) => api("/dms", { username }),
    createGroup: ({ title, usernames, clientId }) => api("/groups", { title, usernames, clientId }),
    members: (chatId) => api(`/chats/${chatId}/members`),
```

---

## Step 4: The full chat

### 4a. The HTML

**In** `chat/index.html`, **find:**

```html
        #chats {
            flex: 1;
```

**Replace with:**

```html
        #new-group {
            margin: 0 12px 12px;
        }

        #group-form {
            display: flex;
            flex-direction: column;
            gap: 8px;
            margin: 0 12px 12px;
            padding: 12px;
            border: 1px solid var(--ffcom-border);
            border-radius: 12px;
        }

        #group-form div {
            display: flex;
            gap: 8px;
        }

        #group-form div button {
            flex: 1;
        }

        #members {
            padding: 8px 16px;
            border-bottom: 1px solid var(--ffcom-border);
            font-size: 14px;
            color: var(--ffcom-text-muted);
        }

        #members summary {
            cursor: pointer;
        }

        #members p {
            margin: 8px 0 0;
        }

        .message .sender {
            font-size: 14px;
            color: var(--ffcom-cyan);
        }

        #chats {
            flex: 1;
```

**In** `chat/index.html`, **find:**

```html
            <ul id="chats"></ul>
```

**Replace with:**

```html
            <button type="button" id="new-group">👥 New group</button>
            <form id="group-form" hidden>
                <label for="group-title">Name of the group</label>
                <input id="group-title" placeholder="Unit 34" maxlength="50" autocomplete="off" required />
                <label for="group-people">Usernames, with commas</label>
                <input id="group-people" placeholder="mai, john" autocomplete="off" autocapitalize="none"
                    spellcheck="false" required />
                <div>
                    <button class="primary">Create</button>
                    <button type="button" id="cancel-group">Cancel</button>
                </div>
            </form>
            <ul id="chats"></ul>
```

**In** `chat/index.html`, **find:**

```html
                <div class="bar" id="filter-bar" hidden>
```

**Replace with:**

```html
                <details id="members" hidden>
                    <summary></summary>
                    <p></p>
                </details>

                <div class="bar" id="filter-bar" hidden>
```

`<details>` is an HTML element that opens and closes by itself. The page shows "3 people", and a click shows their names. It needs no JavaScript.

### 4b. The chat list

**In** `chat/chat.js`, **find:**

```js
import { createChatClient, errorText, guessReply, version } from "/chat/chat-client.js";
```

**Replace with:**

```js
import { chatName, createChatClient, errorText, guessReply, version } from "/chat/chat-client.js";
```

**In** `chat/chat.js`, **find:**

```js
                            $("<strong>", { text: `@${chat.title}` }),
                            $("<span>", { text: chat.lastText ?? "No messages yet" }),
```

**Replace with:**

```js
                            $("<strong>", { text: chatName(chat) }),
                            $("<span>", { text: lastLine(chat) }),
```

**In** `chat/chat.js`, **find:**

```js
function markCurrentChat() {
```

**Replace with:**

```js
// the newest message; in a group also who wrote it
function lastLine(chat) {
    if (chat.lastText === null) return "No messages yet";
    if (chat.kind !== "group") return chat.lastText;
    return `${chat.lastSender === me.username ? "You" : `@${chat.lastSender}`}: ${chat.lastText}`;
}

function markCurrentChat() {
```

### 4c. Create a group

**In** `chat/chat.js`, **find:**

```js
/* ---------- conversation ---------- */
```

**Replace with:**

```js
/* ---------- new group ---------- */

let unsentGroup = null; // the last group that we tried to create

function showGroupForm(isOpen) {
    $("#group-form").prop("hidden", !isOpen);
    $("#new-group").prop("hidden", isOpen);
    $(isOpen ? "#group-title" : "#new-group").trigger("focus");
}

$("#new-group").on("click", () => showGroupForm(true));
$("#cancel-group").on("click", () => showGroupForm(false));

$("#group-form").on("submit", async (event) => {
    event.preventDefault();
    const $create = $("#group-form .primary");
    if ($create.prop("disabled")) return;

    const title = $("#group-title").val().trim();
    const people = $("#group-people").val();

    // the same group as the failed one? then use the same ID, so it's created only once
    if (unsentGroup?.title !== title || unsentGroup.people !== people)
        unsentGroup = { title, people, clientId: crypto.randomUUID() };

    $create.prop("disabled", true);
    try {
        const chat = await client.createGroup({
            title,
            usernames: people.split(/[\s,]+/), // commas, spaces, or both
            clientId: unsentGroup.clientId,
        });
        unsentGroup = null;
        $("#group-title, #group-people").val("");
        $("#status").text(`You are @${me.username}`);
        showGroupForm(false);
        openChat(chat);
        await loadChats();
    } catch (error) {
        showError(error); // the form stays open, so the user can fix it
    } finally {
        $create.prop("disabled", false);
    }
});

/* ---------- conversation ---------- */
```

### 4d. The open group

**In** `chat/chat.js`, **find:**

```js
    if (message.deletedAt) return $row.addClass("deleted").append($("<p>", { text: "Message deleted" }));
```

**Replace with:**

```js
    if (message.chatTitle && message.senderId !== me.id)
        $row.append($("<strong>", { class: "sender", text: `@${message.sender}` }));
    if (message.deletedAt) return $row.addClass("deleted").append($("<p>", { text: "Message deleted" }));
```

**In** `chat/chat.js`, **find:**

```js
    if (!confirm("Delete this message for both of you?")) return;
```

**Replace with:**

```js
    if (!confirm("Delete this message for everyone in this chat?")) return;
```

**In** `chat/chat.js`, **find:**

```js
// newTopic: { id, title } to filter, or nothing to show all messages
```

**Replace with:**

```js
// "3 people", and their names after a click
async function showMembers(chat) {
    const members = await client.members(chat.id);
    if (current?.id !== chat.id) return; // the user opened another chat meanwhile
    $("#members summary").text(`${members.length} people`);
    $("#members p").text(
        members.map(({ username, isOwner }) => `@${username}${isOwner ? " (owner)" : ""}`).join(", "),
    );
    $("#members").prop("hidden", false);
}

// newTopic: { id, title } to filter, or nothing to show all messages
```

**In** `chat/chat.js`, **find:**

```js
    if (current?.id !== chat.id) $("#text").val(""); // don't send a draft to the wrong person
    current = chat;
```

**Replace with:**

```js
    if (current?.id !== chat.id) {
        $("#text").val(""); // don't send a draft to the wrong person
        $("#members").prop({ hidden: true, open: false });
    }
    current = chat;
    if (chat.kind === "group") showMembers(chat).catch(console.error);
```

**In** `chat/chat.js`, **find:**

```js
    $("#chat-title").text(`@${chat.title}`);
```

**Replace with:**

```js
    $("#chat-title").text(chatName(chat));
```

**In** `chat/chat.js`, **find:**

```js
        $("#block").prop("hidden", false);
```

**Replace with:**

```js
        $("#block").prop("hidden", chat.kind === "group"); // you can only block a person
```

**Check:** start `bun run dev`, and open `/chat/`. Press **👥 New group**, type a name and two usernames, and press **Create**. The group opens, and says "3 people".

---

## Step 5: The small chat

Groups appear in the small chat by themselves, because it uses the same list. It only needs the right names.

**In** `chat/small-chat.css`, **find:**

```css
#sc-messages .sc-quote {
```

**Replace with:**

```css
#sc-messages .sc-sender {
    font-size: 14px;
    color: #00d4ff;
}

#sc-messages .sc-quote {
```

**In** `chat/small-chat.js`, **find:**

```js
import { createChatClient, errorText, guessReply, version } from "/chat/chat-client.js";
```

**Replace with:**

```js
import { chatName, createChatClient, errorText, guessReply, version } from "/chat/chat-client.js";
```

**In** `chat/small-chat.js`, **find:**

```js
                                $("<span>", { text: `@${chat.title}` }),
```

**Replace with:**

```js
                                $("<span>", { text: chatName(chat) }),
```

**In** `chat/small-chat.js`, **find:**

```js
        $("#sc-title").text(current ? `@${current.title}` : "Chats");
```

**Replace with:**

```js
        $("#sc-title").text(current ? chatName(current) : "Chats");
```

**In** `chat/small-chat.js`, **find:**

```js
        if (message.deletedAt) return $row.addClass("sc-deleted").append($("<p>", { text: "Message deleted" }));
```

**Replace with:**

```js
        if (message.chatTitle && !isMine)
            $row.append($("<strong>", { class: "sc-sender", text: `@${message.sender}` }));
        if (message.deletedAt) return $row.addClass("sc-deleted").append($("<p>", { text: "Message deleted" }));
```

**In** `chat/small-chat.js`, **find:**

```js
        if (!confirm("Delete this message for both of you?")) return;
```

**Replace with:**

```js
        if (!confirm("Delete this message for everyone in this chat?")) return;
```

---

## Step 6: The final check

Run `bun run typecheck` and `bun run test` once more: **126 passed and 1 failed**. Then start `bun run dev` with three people, such as Luan, Mai and John. Three browsers work, for example Chrome, Firefox and a private window.

**Create it:**

- [ ] Luan creates a group with Mai and John. It opens, says "3 people", and has no Block button.
- [ ] A click on "3 people" shows the names. Luan is the owner.
- [ ] Luan tries a group with a username that doesn't exist. There's a clear message, and the form stays open.

**Write in it:**

- [ ] Luan writes. The group appears for Mai and John without a reload, with the number 1.
- [ ] Mai and John answer. Luan sees their names above the messages.
- [ ] Mai writes in the group from a lesson. John opens the same lesson and the group in the small chat, and sees it in "This lesson".
- [ ] Luan types an answer to Mai in the full chat. Reply is chosen by itself.
- [ ] Mai edits and deletes a message. Everyone sees it.

**Old things still work:**

- [ ] The DM between Luan and Mai is still there, with its messages and its Block button.

**Notifications** (turn them on for John):

- [ ] John closes all pages of the site, and Mai writes in the group. The notification says "👥" with the group's name, and "New message from @mai".

This is a good moment to commit.

---

## Step 7: Put it online

The database changes again, so it comes first. Run these one at a time, and continue only if there's no error:

```txt
bunx cf d1 migrations list 87b10016-ca2d-4cdf-bff9-da80564e334d
bunx cf d1 migrations apply 87b10016-ca2d-4cdf-bff9-da80564e334d
bunx cf deploy --dry-run
bun run deploy
```

**Check:**

1. The first command lists only `0006_chat_groups.sql`. If it also lists `0005_chat_edit.sql`, you haven't put edit and delete online yet. That's fine: both are added in the right order.
2. Online, create a group with a friend, and write in it.

Tell your friends to reload the page. And tell them that they can't leave or mute a group yet: that comes in phase 2. So for now, ask people before you add them.

---

## Common problems

| Problem | Fix |
|---|---|
| "Something went wrong", and the terminal says `no such column: chats.title` | You skipped `bun run db:local` in Step 1. Online, you skipped `migrations apply` in Step 7 |
| A group is called "@Unit 34" | One `chatName` block in Step 4 or 5 is missing |
| The new group doesn't appear for the others | It appears with the first message, or after a reload. Write "Hi!" |
| A group appears several times in the list | The second block in 2c is missing |
| "Nobody has the username @..." | Check the spelling. That person must have opened the chat once and chosen a username |
| "You can't add @..." | One of you blocked the other |
| "You started too many new chats today" | 20 new chats per day, DMs and groups together |

## Good to know

- **The Reply guess in a group:** it chooses the *newest* question about the lesson. If Mai and John both asked something, it can choose the wrong person. Look at the line above the box, and press **Reply** on the right message to change it. The answer is in the right lesson either way.
- **Everyone in the group sees everything,** from the first message on.
- **Two groups can have the same name.** They are still two different groups.

## Where to change things later

| To change | Look at |
|---|---|
| The maximum number of people | `MAX_MEMBERS` in `src/chat.ts` |
| The 👥 icon | `chatName` in `chat/chat-client.js`, and `title:` in `src/push.ts` |
| Who counts as the owner | `created_by` in the table `chats` |
| Add, remove, leave and mute | Phase 2 |
