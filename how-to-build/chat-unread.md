# How to build: unread counts

Right now, if Mai writes to you while you're looking at another chat, it's easy to miss. In this guide you will add a number that shows how many messages you haven't read:

```
  Browser tab:  (3) Chat | FLUENCY FLIX BETA

┌──────────────────┬───────────────────────────┐
│ @mai          2  │ @john                     │
│ Are you there?   ├───────────────────────────┤
│ @anna         1  │ See you!                  │
│ Thank you!       │ From Chat  Reply  10:42   │
│ @john            │                           │
│ See you!         │                           │
└──────────────────┴───────────────────────────┘
```

This guide continues from [chat-online.md](chat-online.md). Finish that one first. You build everything on your computer, and it goes online only in the last step.

## The main idea

How does the server know what you haven't read? It could save "read" or "not read" for every message, but that's a lot of data. There's a simpler way: a **bookmark**.

Message IDs always go up. So for each person in each chat, we remember only one number: the ID of the last message they read.

```
Messages in the chat:    101   102   103   104   105
                                ▲
                     Luan's bookmark = 102

Unread for Luan = messages after 102 that Luan didn't write
```

- When Luan reads the chat, the bookmark moves to 105, and the number disappears.
- Mai has her own bookmark, because she reads at her own speed.
- Your own messages never count.

A real book works the same way. You don't mark every page. You put one bookmark in it.

### When is a message "read"?

This is the hard part, and only the page can know it. We say a message is read when **all** of these are true:

1. The chat is open on the screen. On a phone, that means you aren't in the chat list.
2. The browser tab is the one you're looking at.
3. You're at the end of the conversation, not scrolled up to old messages.
4. No filter is on, because a filter hides messages.

### The files

| File | Change |
|---|---|
| `migrations/0003_chat_unread.sql` | new: the bookmark |
| `src/chat.ts` | count unread messages, and one new route that moves the bookmark |
| `chat/chat-client.js` | one new function |
| `chat/index.html`, `chat/chat.js` | the numbers |
| `test/chat.test.ts` | new tests |

## Before you start

1. **Commit your work.**
2. Run `bun run test`. You should see **71 passed and 1 failed** (the missing transcript for `34-br-pr-blends-2`).

---

## Step 1: Add the bookmark

**Create** `migrations/0003_chat_unread.sql`:

```sql
-- the bookmark: the last message this person read in this chat
ALTER TABLE members ADD COLUMN last_read_id INTEGER NOT NULL DEFAULT 0;

-- start with everything read, or all old messages would suddenly be "new"
UPDATE members
SET last_read_id = COALESCE((SELECT MAX(id) FROM messages WHERE chat_id = members.chat_id), 0);
```

Why in `members`? That table already has one row for each person in each chat, which is exactly what a bookmark needs.

`COALESCE(x, 0)` means "use x, but if there is no x, use 0". An empty chat has no last message.

Stop `bun run dev` with Ctrl+C if it's running.

**Run:**

```txt
bun run db:local
```

**Check:** you see `0003_chat_unread.sql: created`. The other two say `already done`.

---

## Step 2: The server

### 2a. Count

**In** `src/chat.ts`, **find:**

```ts
        `SELECT chats.id, users.username AS title, last.body AS lastText
```

**Replace with:**

```ts
        `SELECT chats.id, users.username AS title, last.body AS lastText,
       (SELECT COUNT(*) FROM (
         SELECT 1 FROM messages
         WHERE chat_id = chats.id AND id > mine.last_read_id AND sender_id <> mine.user_id
         LIMIT 100
       )) AS unread
```

In words: "count the messages after my bookmark that I didn't write".

`LIMIT 100` stops counting at 100. The page shows "99+" for that, so an exact number isn't needed, and the database has less work.

### 2b. Move the bookmark

**In** `src/chat.ts`, **find:**

```ts
// tell every member's open tabs, including the sender's other tabs
```

**Replace with:**

```ts
// "I have read everything up to this message": { lastId: 105 }
chat.post('/chats/:id/read', async (c) => {
    const chatId = Number(c.req.param('id'))
    const userId = c.get('userId')
    if (!(await isMember(chatId, userId))) return c.json({ error: 'Chat not found' }, 404)

    const body = await readBody(c.req.raw)
    if (!Number.isSafeInteger(body?.lastId)) return c.json({ error: 'Bad message ID' }, 400)

    // MAX: the bookmark only moves forward
    // the inner SELECT: never past the last message that really exists in this chat
    await env.DB.prepare(
        `UPDATE members
     SET last_read_id = MAX(last_read_id, COALESCE(
       (SELECT MAX(id) FROM messages WHERE chat_id = ? AND id <= ?), 0))
     WHERE chat_id = ? AND user_id = ?`,
    )
        .bind(chatId, body.lastId, chatId, userId)
        .run()
    return c.json({ ok: true })
})

// tell every member's open tabs, including the sender's other tabs
```

**Why does it only move forward?** Imagine your phone and your computer are both open. The phone says "read up to 105". A moment later, a slow request from the computer says "read up to 103". Without `MAX`, two messages would become unread again.

**Why a new route?** The server could move the bookmark each time you *load* messages. But the page also loads messages in a hidden tab, when nobody is looking.

### 2c. Test it

One old test checks the chat list exactly, so it needs the new number.

**In** `test/chat.test.ts`, **find:**

```ts
        expect((await call('id-mai', '/chats')).body).toEqual([{ id: dm, title: 'luan', lastText: 'Hello' }])
```

**Replace with:**

```ts
        expect((await call('id-mai', '/chats')).body).toEqual([
            { id: dm, title: 'luan', lastText: 'Hello', unread: 1 },
        ])
```

**Add at the end of** `test/chat.test.ts`:

```ts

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
```

**Run:**

```txt
bun run typecheck
bun run test
```

**Check:** you see **76 passed and 1 failed** (the same missing transcript).

---

## Step 3: The page

### 3a. The style

**In** `chat/index.html`, **find:**

```css
        /* ---------- conversation ---------- */
```

**Replace with:**

```css
        #chats .unread {
            float: right;
            min-width: 24px;
            margin-left: 8px;
            padding: 0 7px;
            border-radius: 12px;
            background: var(--ffcom-primary);
            color: #fff;
            font-size: 13px;
            line-height: 24px;
            text-align: center;
        }

        /* ---------- conversation ---------- */
```

### 3b. Talk to the server

**In** `chat/chat-client.js`, **find:**

```js
    setBlocked: (chatId, blocked) => api(`/chats/${chatId}/block`, { blocked }),
```

**Replace with:**

```js
    setBlocked: (chatId, blocked) => api(`/chats/${chatId}/block`, { blocked }),
    markRead: (chatId, lastId) => api(`/chats/${chatId}/read`, { lastId }),
```

### 3c. Decide what is read

**In** `chat/chat.js`, **find:**

```js
/* ---------- blocking ---------- */
```

**Replace with:**

```js
/* ---------- unread ---------- */

let readUpTo = 0; // the last message in the open chat that we told the server about

// can the user really see the newest messages of the open chat?
const isLooking = () =>
    !document.hidden && // this browser tab is in front
    !topic && // no filter is hiding messages
    $("#open-chat").is(":visible") && // on a phone, the chat list covers the chat
    isAtEnd();

// move my bookmark, if there is something new on the screen
async function markRead() {
    const lastId = Number($("#messages").children().last().attr("data-id") ?? 0);
    if (lastId <= readUpTo || !isLooking()) return;

    readUpTo = lastId;
    try {
        await client.markRead(current.id, lastId);
        refreshChatsSoon();
    } catch (error) {
        readUpTo = 0; // try again the next time something happens
        console.error(error);
    }
}

// the number next to a chat, or nothing
const unreadBadge = (count) =>
    count ? $("<b>", { class: "unread", title: "Unread messages", text: count > 99 ? "99+" : count }) : null;

const pageTitle = document.title;

// "(3) Chat | FLUENCY FLIX BETA"
function showTotal(chats) {
    const total = chats.reduce((sum, chat) => sum + chat.unread, 0);
    document.title = total ? `(${total > 99 ? "99+" : total}) ${pageTitle}` : pageTitle;
}

$("#scroller").on("scroll", markRead);

// the user came back to this tab
document.addEventListener("visibilitychange", () => {
    if (document.hidden || !me?.username) return;
    markRead();
    refreshChatsSoon(); // maybe you read something on your phone meanwhile
});

/* ---------- blocking ---------- */
```

`isLooking` is the four rules from the beginning, in code. If you ever want to change what "read" means, change it there.

### 3d. Use it

**First, the list.** Show the numbers.

**In** `chat/chat.js`, **find:**

```js
let listTimer;
```

**Replace with:**

```js
let listTimer;
let listNumber = 0; // ignores an old list that arrives after a newer one
```

**In** `chat/chat.js`, **find:**

```js
    const chats = await client.chats();
```

**Replace with:**

```js
    const thisList = ++listNumber;
    const chats = await client.chats();
    if (thisList !== listNumber) return;

    // you are reading this chat right now, so don't flash a number for it
    const open = chats.find((chat) => chat.id === current?.id);
    if (open && isLooking()) open.unread = 0;
    showTotal(chats);

```

**In** `chat/chat.js`, **find:**

```js
                            $("<strong>", { text: `@${chat.title}` }),
```

**Replace with:**

```js
                            unreadBadge(chat.unread),
                            $("<strong>", { text: `@${chat.title}` }),
```

**Next, a new message arrives** while the chat is open.

**In** `chat/chat.js`, **find:**

```js
            if (wasAtEnd) scrollToEnd(); // don't move someone who is reading old messages
```

**Replace with:**

```js
            if (wasAtEnd) scrollToEnd(); // don't move someone who is reading old messages
            markRead();
```

**Last, you open a chat.**

**In** `chat/chat.js`, **find:**

```js
    const thisLoad = ++loadNumber;
```

**Replace with:**

```js
    const thisLoad = ++loadNumber;
    readUpTo = 0;
```

**In** `chat/chat.js`, **find:**

```js
        $("#block").prop("hidden", false);
        scrollToEnd();
```

**Replace with:**

```js
        $("#block").prop("hidden", false);
        scrollToEnd();
        markRead();
```

**Run:**

```txt
bun run build
```

**Check:** the build finishes without errors.

---

## Step 4: The final check

Start `bun run dev` and use two windows, such as Luan and Mai. Luan needs **two chats**, so use a third account or an old chat.

- [ ] Luan looks at another chat. Mai sends two messages. Luan sees **2** next to @mai, without a reload.
- [ ] Luan's browser tab starts with **(2)**.
- [ ] Luan opens the chat with Mai. Both numbers disappear.
- [ ] Luan reloads the page. The numbers don't come back.
- [ ] Luan keeps the chat with Mai open. Mai sends a message. No number appears.
- [ ] Luan switches to a different browser tab. Mai sends a message. The chat's tab shows **(1)**. Luan goes back, and it disappears.
- [ ] Luan scrolls up in a long chat. Mai sends a message. A number appears, and it disappears when Luan scrolls down to the end.
- [ ] Make the window narrow, like a phone, and press **← Chats**. Mai sends a message. A number appears.

This is a good moment to commit.

---

## Step 5: Put it online

**The database goes first, then the app.** The new code needs the bookmark, but the old code doesn't mind it. If you deploy first, your friends' chat list breaks until the bookmark exists.

**Run these one by one, and stop if one fails:**

```txt
bunx cf d1 migrations list 87b10016-ca2d-4cdf-bff9-da80564e334d
bunx cf d1 migrations apply 87b10016-ca2d-4cdf-bff9-da80564e334d
bunx cf deploy --dry-run
bun run deploy
```

**Check:**

1. The first command lists only `0003_chat_unread.sql`.
2. After the deploy, open your online chat. Your old messages are there, and **nothing is unread**.
3. Ask a friend to write to you while you look at another chat. A number appears.

Friends who have the chat open must reload to see the numbers.

---

## Common problems

| Problem | Fix |
|---|---|
| "Something went wrong" and the terminal says `no such column: last_read_id` | You skipped `bun run db:local` in Step 1. Online, you skipped `migrations apply` in Step 5 |
| The list says "undefined", or the tab says "(NaN)" | The change in Step 2a is missing |
| The number never disappears | Check the two `markRead();` lines in Step 3d, and the `markRead` line in `chat-client.js` |
| The number disappears although you didn't look | The page counts as "seen" when it's visible, even if you're looking at a different window next to it |
| The test "saves a message and tells both people" fails | You skipped the change to the old test in Step 2c |

## Good to know

- **The other person can't see what you've read.** Telegram shows ✓✓ for that. You now have the data for it, because Mai's bookmark says how far Mai has read. But some people don't like it, so ask your friends first.
- **Two devices:** if you read a chat on your phone, the number on your computer disappears when you go back to that tab, or when the next message arrives.
- **Blocked people:** messages from before the block still count until you open the chat.

## Where to change things later

| To change | Look at |
|---|---|
| What counts as "read" | `isLooking` in `chat/chat.js` |
| What is counted | the `unread` part of the `/chats` route in `src/chat.ts` |
| How the number looks | `#chats .unread` in `chat/index.html` |
| Push notifications | send one only for messages after the person's bookmark, so nobody gets a notification for something they already read |
