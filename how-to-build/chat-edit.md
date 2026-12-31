# Edit, delete, and never forget Reply

After this guide, you can fix a mistake in the chat:

- **Edit** your own message. Everyone sees the new text at once, with the word "edited".
- **Delete** your own message. The others see "Message deleted".
- **Fix a forgotten Reply:** while you edit, choose which message yours answers.
- **Forget less often:** when you start answering a question from a lesson, the chat chooses **Reply** for you.

It works in the full chat and in the small chat.

## The main idea

### The mistake

Mai asks a question from a lesson. Luan reads it in the full chat, types an answer, and forgets **Reply**. The answer is saved with the topic `chat`, so Mai doesn't see it in "This lesson".

| Fix | Does it help? |
|---|---|
| Delete the answer and send it again | Yes, but it's extra work |
| Edit only the text | No. The words change, but the message stays in the wrong place |
| Edit, and also choose the Reply | Yes. The message moves to the lesson |
| The chat chooses Reply for you | Best. The mistake doesn't happen |

This guide builds all of them.

### How does the chat know that you are answering?

It doesn't know. It guesses, with one simple rule. When you type the **first letter**:

1. Look at the newest message on the screen.
2. Is it about another page, such as a lesson? Then you are probably still talking about that.
3. So choose Reply, to the last thing the other person said about that page.

You always see the guess above the message box. If it's wrong, press **Not a reply**, and it stays away until you start a new message. If you talk about something else, the newest message is a normal one again, so the guessing stops by itself.

### Why not remove a deleted message completely?

The server erases the **text**, but keeps an empty row in the table. There are three reasons:

- Answers to it still make sense: they show "Message deleted" as the question.
- Someone who was offline finds out later that it was deleted.
- The rate limit still counts it. Otherwise, someone could send and delete without end.

### Which version is newer?

Changes travel through the internet, and an old copy can arrive after a new one. So each message has a time, `edited_at`. The page only accepts a copy that is newer than the one it shows. Deleted always wins.

### The files

| File | What changes |
|---|---|
| `migrations/0005_chat_edit.sql` | New: two columns for messages |
| `src/chat.ts` | Two new routes: edit and delete |
| `src/push.ts` | No notification for a deleted message |
| `test/chat.test.ts` | New tests |
| `chat/chat-client.js` | The new API calls, and the guessing rule |
| `chat/index.html`, `chat/chat.js` | The full chat |
| `chat/small-chat.css`, `chat/small-chat.js` | The small chat |

## Before you start

- Finish `chat-small.md` first, and commit your work.
- In each step: find the first block, and replace it with the second one. Use the copy button, so you don't miss a line.

---

## Step 1: The database

**Create** `migrations/0005_chat_edit.sql`:

```sql
-- both are empty for a normal message
ALTER TABLE messages ADD COLUMN edited_at INTEGER;

ALTER TABLE messages ADD COLUMN deleted_at INTEGER;
```

Stop `bun run dev` if it's running, then run:

```txt
bun run db:local
```

**Check:** the last line says `0005_chat_edit.sql: created`. Your old messages are still there.

---

## Step 2: The server

### 2a. Send the two new columns to the browser

**In** `src/chat.ts`, **find:**

```ts
    replyText: string | null
    replySender: string | null
}
```

**Replace with:**

```ts
    replyText: string | null
    replySender: string | null
    editedAt: number | null
    deletedAt: number | null
}
```

**In** `src/chat.ts`, **find:**

```ts
    parent.body AS replyText, parent_user.username AS replySender
```

**Replace with:**

```ts
    parent.body AS replyText, parent_user.username AS replySender,
    m.edited_at AS editedAt, m.deleted_at AS deletedAt
```

### 2b. Deleted messages don't count

A deleted message isn't unread, and it isn't the last message in the chat list.

**In** `src/chat.ts`, **find:**

```ts
         WHERE chat_id = chats.id AND id > mine.last_read_id AND sender_id <> mine.user_id
```

**Replace with:**

```ts
         WHERE chat_id = chats.id AND id > mine.last_read_id AND sender_id <> mine.user_id
           AND deleted_at IS NULL
```

**In** `src/chat.ts`, **find:**

```ts
       ON last.id = (SELECT MAX(id) FROM messages WHERE chat_id = chats.id)
```

**Replace with:**

```ts
       ON last.id = (SELECT MAX(id) FROM messages WHERE chat_id = chats.id AND deleted_at IS NULL)
```

**In** `src/chat.ts`, **find:**

```ts
     WHERE m.chat_id = ? AND m.id > members.last_read_id AND m.sender_id <> ? AND m.topic <> ?`,
```

**Replace with:**

```ts
     WHERE m.chat_id = ? AND m.id > members.last_read_id AND m.sender_id <> ? AND m.topic <> ?
       AND m.deleted_at IS NULL`,
```

And you can't answer a deleted message.

**In** `src/chat.ts`, **find:**

```ts
                ? await env.DB.prepare('SELECT topic FROM messages WHERE id = ? AND chat_id = ?')
```

**Replace with:**

```ts
                ? await env.DB.prepare('SELECT topic FROM messages WHERE id = ? AND chat_id = ? AND deleted_at IS NULL')
```

### 2c. The two new routes

**In** `src/chat.ts`, **find:**

```ts
// the browser needs our public key before it can turn notifications on
```

**Replace with:**

```ts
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
```

- **`findMine`** is the lock on the door. It looks for your user ID in the row, so nobody can change a message of someone else, whatever their browser sends.
- **Editing sends no notification** and doesn't make the message unread again.

### 2d. No notification for a deleted message

The server waits 3 seconds before it sends a notification. If you delete the message in that time, nobody should hear about it.

**In** `src/push.ts`, **find:**

```ts
         WHERE chat_id = m.chat_id AND id > m.last_read_id AND sender_id <> m.user_id
```

**Replace with:**

```ts
         WHERE chat_id = m.chat_id AND id > m.last_read_id AND sender_id <> m.user_id
           AND deleted_at IS NULL
```

**In** `src/push.ts`, **find:**

```ts
        results.map((device) =>
            send(device, {
```

**Replace with:**

```ts
        // unread is 0 if everything new was deleted meanwhile
        results.filter((device) => device.unread > 0).map((device) =>
            send(device, {
```

### 2e. Test it

**In** `test/chat.test.ts`, **find:**

```ts
describe('push notifications', () => {
```

**Replace with:**

```ts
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

describe('push notifications', () => {
```

**In** `test/chat.test.ts`, **find:**

```ts
    it('forgets a device that is gone', async () => {
```

**Replace with:**

```ts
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
```

**Check:** run

```txt
bun run typecheck
bun run test
```

`typecheck` shows no errors, and the tests say **108 passed and 1 failed**. The failed one is the old missing transcript.

This is a good moment to commit.

---

## Step 3: What both chats share

### 3a. The new API calls

**In** `chat/chat-client.js`, **find:**

```js
    pushKey: () => api("/push"),
```

**Replace with:**

```js
    edit: (chatId, id, { text, replyToId }) => api(`/chats/${chatId}/messages/${id}/edit`, { text, replyToId }),
    remove: (chatId, id) => api(`/chats/${chatId}/messages/${id}/delete`, {}),
    pushKey: () => api("/push"),
```

### 3b. The two rules

**In** `chat/chat-client.js`, **find:**

```js
// getSource says where the user is now, for example { page: "chat" }
```

**Replace with:**

```js
// the higher number is the newer copy of a message; deleted always wins
export const version = (message) => (message.deletedAt ? Infinity : (message.editedAt ?? 0));

// The user starts to write. Are they answering something about another page?
// messages: what is on the screen, oldest first
// here: the topic that a message gets without a reply
export function guessReply(messages, myId, here) {
  const visible = messages.filter((message) => !message.deletedAt);
  const topic = visible.at(-1)?.topic; // what the conversation is about now
  if (!topic || topic === here || topic === "chat") return null;
  return visible.findLast((message) => message.topic === topic && message.senderId !== myId) ?? null;
}

// getSource says where the user is now, for example { page: "chat" }
```

**Why `topic === "chat"`?** On a lesson page, the newest message can be a normal "Hi" from the full chat. If you then write about the lesson, it should stay with the lesson.

### 3c. Changes that you missed while offline

Until now, `catchUp` only asked for *new* messages. But an old message can change too.

**In** `chat/chat-client.js`, **find:**

```js
      } while (page.hasMore);
```

**Replace with:**

```js
      } while (page.hasMore);

      // maybe someone edited or deleted something meanwhile, so look at the newest page again
      const newest = await api(`/chats/${chat.chatId}/messages`);
      if (chat === watched) newest.messages.forEach((message) => onMessage(message));
```

---

## Step 4: The full chat

### 4a. The HTML

**In** `chat/index.html`, **find:**

```html
        .meta {
            display: flex;
```

**Replace with:**

```html
        .message.deleted {
            border: 1px solid var(--ffcom-border);
            background: none;
            color: var(--ffcom-text-muted);
            font-style: italic;
        }

        /* on a phone, show the whole hint */
        #edit-bar span {
            white-space: normal;
        }

        .meta {
            display: flex;
```

**In** `chat/index.html`, **find:**

```html
                <div class="bar" id="reply-bar" hidden>
                    <span id="reply-text"></span>
                    <button type="button" id="cancel-reply">Cancel</button>
                </div>
```

**Replace with:**

```html
                <div class="bar" id="edit-bar" hidden>
                    <span>Edit your message. Forgot to reply? Press Reply on the question.</span>
                    <button type="button" id="cancel-edit">Cancel</button>
                </div>

                <div class="bar" id="reply-bar" hidden>
                    <span id="reply-text"></span>
                    <button type="button" id="cancel-reply">Not a reply</button>
                </div>
```

People can now delete messages themselves, so the note on the username page changes too.

**In** `chat/index.html`, **find:**

```html
            shows the page you sent it from. To have your messages deleted, ask the person who invited you.</p>
```

**Replace with:**

```html
            shows the page you sent it from. You can edit and delete your own messages.</p>
```

### 4b. Remember what we are editing

**In** `chat/chat.js`, **find:**

```js
import { createChatClient, errorText } from "/chat/chat-client.js";
```

**Replace with:**

```js
import { createChatClient, errorText, guessReply, version } from "/chat/chat-client.js";
```

**In** `chat/chat.js`, **find:**

```js
let replyTo = null; // the message we are answering
```

**Replace with:**

```js
let replyTo = null; // the message we are answering
let editing = null; // my message that we are changing
let draft = ""; // what was in the box before we started to edit
let isWriting = false; // did we already guess the reply for the text in the box?
```

**In** `chat/chat.js`, **find:**

```js
        const isVisible = message.chatId === current?.id && (!topic || message.topic === topic.id);
        if (isVisible) {
            const wasAtEnd = isAtEnd();
            addMessage(message);
```

**Replace with:**

```js
        if (message.chatId === current?.id) {
            const wasAtEnd = isAtEnd();
            updateMessage(message);
```

The filter isn't gone. It moves to `addMessage`, because a message can now also *leave* a filter.

### 4c. The buttons on a message

**In** `chat/chat.js`, **find:**

```js
        $("<button>", { type: "button", text: "Reply" }).on("click", () => setReply(message)),
        $("<span>", { text: formatDate(message.createdAt) }),
    );

    const $row = $("<li>", { class: "message", "data-id": message.id });
    $row.toggleClass("mine", message.senderId === me.id);
    if (message.replyToId)
        $row.append($("<p>", { class: "quote", text: `@${message.replySender}: ${message.replyText}` }));
```

**Replace with:**

```js
        $("<button>", { type: "button", text: "Reply" }).on("click", () => setReply(message)),
    );
    if (message.senderId === me.id)
        $meta.append(
            $("<button>", { type: "button", text: "Edit" }).on("click", () => startEdit(message)),
            $("<button>", { type: "button", text: "Delete" }).on("click", () => deleteMessage(message)),
        );
    $meta.append($("<span>", { text: formatDate(message.createdAt) + (message.editedAt ? ", edited" : "") }));

    const $row = $("<li>", { class: "message", "data-id": message.id }).data("message", message);
    $row.toggleClass("mine", message.senderId === me.id);
    if (message.deletedAt) return $row.addClass("deleted").append($("<p>", { text: "Message deleted" }));
    if (message.replyToId) $row.append($("<p>", { class: "quote", text: quoteText(message) }));
```

`.data("message", message)` keeps the whole message on its row. We need it later, to compare versions and to guess the reply.

### 4d. Reply, edit and delete

**In** `chat/chat.js`, **find:**

```js
function setReply(message) {
    replyTo = message;
    $("#reply-bar").prop("hidden", !message);
    if (!message) return;
    $("#reply-text").text(`Reply to @${message.sender}: ${message.text}`);
    $("#text").trigger("focus");
}

$("#cancel-reply").on("click", () => setReply(null));
```

**Replace with:**

```js
// a message is never empty, so an empty text means that it was deleted
const quoteText = (message) => `@${message.replySender}: ${message.replyText || "Message deleted"}`;

function setReply(message) {
    const wasAtEnd = isAtEnd();
    replyTo = message;
    $("#reply-bar").prop("hidden", !message);
    if (message) {
        $("#reply-text").text(`Reply to @${message.sender}: ${message.text || "Message deleted"}`);
        $("#text").trigger("focus");
    }
    if (wasAtEnd) scrollToEnd(); // the bar takes some space
}

$("#cancel-reply").on("click", () => {
    setReply(null);
    $("#text").trigger("focus");
});

// the first letter of a new message: is it an answer to something from a lesson?
$("#text").on("input", () => {
    if (!$("#text").val()) return (isWriting = false);
    if (isWriting) return;
    isWriting = true; // guess only once, so "Not a reply" stays that way
    if (replyTo || editing) return;
    const messages = $("#messages").children().toArray().map((row) => $(row).data("message"));
    const question = guessReply(messages, me.id, "chat");
    if (question) setReply(question);
});

/* ---------- edit and delete ---------- */

function startEdit(message) {
    if (isBlocked) return $("#status").text("Unblock this person before you edit a message.");
    if (!editing) draft = $("#text").val(); // keep what they were writing
    editing = message;
    $("#edit-bar").prop("hidden", false);
    $("#send").text("Save");
    $("#text").val(message.text);
    // show what it answers now, in the same bar as always
    setReply(
        message.replyToId ? { id: message.replyToId, sender: message.replySender, text: message.replyText } : null,
    );
    $("#text").trigger("focus");
}

function stopEdit() {
    if (!editing) return;
    editing = null;
    isWriting = false;
    $("#edit-bar").prop("hidden", true);
    $("#send").text("Send");
    $("#text").val(draft);
    setReply(null);
}

$("#cancel-edit").on("click", stopEdit);

async function saveEdit(text) {
    const { id, chatId } = editing;
    $("#send").prop("disabled", true);
    try {
        const message = await client.edit(chatId, id, { text, replyToId: replyTo?.id ?? null });
        $("#status").text(`You are @${me.username}`);
        if (editing?.id === id) stopEdit();
        if (current.id === chatId) updateMessage(message);
        refreshChatsSoon();
    } catch (error) {
        showError(error); // the text stays in the box, so the user can try again
    } finally {
        $("#send").prop("disabled", false);
    }
}

async function deleteMessage(message) {
    if (!confirm("Delete this message for both of you?")) return;
    try {
        const deleted = await client.remove(message.chatId, message.id);
        if (current.id === message.chatId) updateMessage(deleted);
        refreshChatsSoon();
    } catch (error) {
        showError(error);
    }
}
```

- **While you edit, Reply works as always.** That's how you fix a forgotten one: press **Edit**, press **Reply** on the question, then **Save**.
- **`draft`** saves a message that you were writing. After the edit, it's back in the box.

### 4e. Show the new version

**In** `chat/chat.js`, **find:**

```js
// put a message in its place; does nothing if it's already on the page
function addMessage(message) {
    const rows = $("#messages").children().toArray();
    if (rows.some((row) => Number(row.dataset.id) === message.id)) return;

```

**Replace with:**

```js
// a message arrived: a new one, or a new version of an old one
function updateMessage(message) {
    if (message.deletedAt) {
        if (editing?.id === message.id) stopEdit();
        else if (replyTo?.id === message.id && !editing) setReply(null);
    }

    // answers show a piece of the question, so change that too
    for (const row of $("#messages").children().toArray()) {
        const answer = $(row).data("message");
        if (answer.replyToId !== message.id) continue;
        answer.replyText = message.text;
        $(row).find(".quote").text(quoteText(answer));
    }

    // too old for this page? then "Load older messages" will bring it
    const first = $("#messages").children().first().data("message");
    const isTooOld = !$("#older").prop("hidden") && message.id < first?.id;
    if (!isTooOld) addMessage(message);
}

// put a message in its place, or replace an older version of it
function addMessage(message) {
    const rows = $("#messages").children().toArray();
    const old = rows.find((row) => Number(row.dataset.id) === message.id);
    if (old && version(message) <= version($(old).data("message"))) return;
    if (topic && message.topic !== topic.id) return old?.remove(); // not part of this filter
    if (old) return $(old).replaceWith(messageRow(message));

```

**In** `chat/chat.js`, **find:**

```js
    topic = newTopic;
    setReply(null);
```

**Replace with:**

```js
    topic = newTopic;
    stopEdit();
    setReply(null);
    isWriting = false;
```

**In** `chat/chat.js`, **find:**

```js
    isBlocked = blocked;
```

**Replace with:**

```js
    isBlocked = blocked;
    if (blocked) stopEdit();
```

### 4f. The Send button

**In** `chat/chat.js`, **find:**

```js
    if (!text || $("#send").prop("disabled")) return;
```

**Replace with:**

```js
    if (!text || $("#send").prop("disabled")) return;
    if (editing) return saveEdit(text);
```

**In** `chat/chat.js`, **find:**

```js
            if ($("#text").val().trim() === text) $("#text").val("");
            if (replyTo?.id === replyToId) setReply(null);
```

**Replace with:**

```js
            if (editing) draft = ""; // they pressed Edit while this was sending
            else {
                if ($("#text").val().trim() === text) $("#text").val("");
                if ((replyTo?.id ?? null) === replyToId) setReply(null);
                isWriting = false;
            }
```

**Check:** start `bun run dev`, and open `/chat/` as two people in two browsers.

1. Send a message, press **Edit**, change it and press **Save**. The other person sees the new text without a reload, and the word "edited".
2. **Delete** it. Both see "Message deleted".

---

## Step 5: The small chat

The same ideas again, with the `sc-` names.

### 5a. How it looks

**In** `chat/small-chat.css`, **find:**

```css
.sc-meta {
    display: flex;
```

**Replace with:**

```css
#sc-messages li.sc-deleted {
    border: 1px solid var(--sc-border);
    background: none;
    color: var(--sc-muted);
    font-style: italic;
}

.sc-meta {
    display: flex;
```

### 5b. The HTML and the memory

**In** `chat/small-chat.js`, **find:**

```js
import { createChatClient, errorText } from "/chat/chat-client.js";
```

**Replace with:**

```js
import { createChatClient, errorText, guessReply, version } from "/chat/chat-client.js";
```

**In** `chat/small-chat.js`, **find:**

```js
        <div class="sc-bar" id="sc-reply" hidden>
            <span></span>
            <button type="button">Cancel</button>
        </div>
```

**Replace with:**

```js
        <div class="sc-bar" id="sc-edit" hidden>
            <span>Edit your message</span>
            <button type="button">Cancel</button>
        </div>
        <div class="sc-bar" id="sc-reply" hidden>
            <span></span>
            <button type="button">Not a reply</button>
        </div>
```

**In** `chat/small-chat.js`, **find:**

```js
    let replyTo = null; // the message we are answering
```

**Replace with:**

```js
    let replyTo = null; // the message we are answering
    let editing = null; // my message that we are changing
    let draft = ""; // what was in the box before we started to edit
    let isWriting = false; // did we already guess the reply for the text in the box?
    let hasMore = false; // are there older messages that we don't show?
```

**In** `chat/small-chat.js`, **find:**

```js
            if (message.chatId === current?.id && (showAll || message.topic === pageTopic())) {
                const wasAtEnd = isAtEnd();
                addMessage(message);
```

**Replace with:**

```js
            if (message.chatId === current?.id) {
                const wasAtEnd = isAtEnd();
                updateMessage(message);
```

### 5c. Leave the edit when you go somewhere else

**In** `chat/small-chat.js`, **find:**

```js
    $("#sc-back").on("click", () => {
        current = null;
```

**Replace with:**

```js
    $("#sc-back").on("click", () => {
        stopEdit();
        current = null;
```

**In** `chat/small-chat.js`, **find:**

```js
        if (current?.id !== chat.id) $("#sc-text").val(""); // don't send a draft to the wrong person
```

**Replace with:**

```js
        stopEdit();
        if (current?.id !== chat.id) $("#sc-text").val(""); // don't send a draft to the wrong person
```

**In** `chat/small-chat.js`, **find:**

```js
        readUpTo = 0;
        setReply(null);
        $("#sc-messages").empty();
```

**Replace with:**

```js
        readUpTo = 0;
        hasMore = false;
        stopEdit();
        setReply(null);
        isWriting = false;
        $("#sc-messages").empty();
```

**In** `chat/small-chat.js`, **find:**

```js
            page.messages.forEach(addMessage);
            $("#sc-form").prop("hidden", page.blocked);
```

**Replace with:**

```js
            page.messages.forEach(addMessage);
            hasMore = page.hasMore;
            if (page.blocked) stopEdit();
            $("#sc-form").prop("hidden", page.blocked);
```

### 5d. The messages

**In** `chat/small-chat.js`, **find:**

```js
    function messageRow(message) {
        const $row = $("<li>", { "data-id": message.id }).toggleClass("sc-mine", message.senderId === me.id);
        if (message.replyToId)
            $row.append($("<p>", { class: "sc-quote", text: `@${message.replySender}: ${message.replyText}` }));
        return $row.append(
            $("<p>", { text: message.text }),
            $("<div>", { class: "sc-meta" }).append(
                placeOf(message),
                $("<button>", { type: "button", text: "Reply" }).on("click", () => setReply(message)),
            ),
        );
    }

    // put a message in its place; does nothing if it's already there
    function addMessage(message) {
        const rows = $("#sc-messages").children().toArray();
        if (rows.some((row) => Number(row.dataset.id) === message.id)) return;
```

**Replace with:**

```js
    // a message is never empty, so an empty text means that it was deleted
    const quoteText = (message) => `@${message.replySender}: ${message.replyText || "Message deleted"}`;

    function messageRow(message) {
        const isMine = message.senderId === me.id;
        const $row = $("<li>", { "data-id": message.id }).data("message", message).toggleClass("sc-mine", isMine);
        if (message.deletedAt) return $row.addClass("sc-deleted").append($("<p>", { text: "Message deleted" }));

        if (message.replyToId) $row.append($("<p>", { class: "sc-quote", text: quoteText(message) }));
        const $meta = $("<div>", { class: "sc-meta" }).append(
            placeOf(message),
            $("<button>", { type: "button", text: "Reply" }).on("click", () => setReply(message)),
        );
        if (isMine)
            $meta.append(
                $("<button>", { type: "button", text: "Edit" }).on("click", () => startEdit(message)),
                $("<button>", { type: "button", text: "Delete" }).on("click", () => deleteMessage(message)),
            );
        if (message.editedAt) $meta.append($("<span>", { text: "edited" }));
        return $row.append($("<p>", { text: message.text }), $meta);
    }

    // a message arrived: a new one, or a new version of an old one
    function updateMessage(message) {
        if (message.deletedAt) {
            if (editing?.id === message.id) stopEdit();
            else if (replyTo?.id === message.id && !editing) setReply(null);
        }

        // answers show a piece of the question, so change that too
        const rows = $("#sc-messages").children().toArray();
        for (const row of rows) {
            const answer = $(row).data("message");
            if (answer.replyToId !== message.id) continue;
            answer.replyText = message.text;
            $(row).find(".sc-quote").text(quoteText(answer));
        }

        const isTooOld = hasMore && message.id < Number(rows[0]?.dataset.id);
        if (!isTooOld) addMessage(message);
    }

    // put a message in its place, or replace an older version of it
    function addMessage(message) {
        const rows = $("#sc-messages").children().toArray();
        const old = rows.find((row) => Number(row.dataset.id) === message.id);
        if (old && version(message) <= version($(old).data("message"))) return;
        if (!showAll && message.topic !== pageTopic()) return old?.remove(); // not about this page
        if (old) return $(old).replaceWith(messageRow(message));
```

### 5e. Write, edit and delete

**In** `chat/small-chat.js`, **find:**

```js
    function setReply(message) {
        replyTo = message;
        $("#sc-reply").prop("hidden", !message);
        if (!message) return;
        $("#sc-reply span").text(`Reply to @${message.sender}: ${message.text}`);
        $("#sc-text").trigger("focus");
    }

    $("#sc-reply button").on("click", () => setReply(null));
```

**Replace with:**

```js
    function setReply(message) {
        const wasAtEnd = isAtEnd();
        replyTo = message;
        $("#sc-reply").prop("hidden", !message);
        if (message) {
            $("#sc-reply span").text(`Reply to @${message.sender}: ${message.text || "Message deleted"}`);
            $("#sc-text").trigger("focus");
        }
        if (wasAtEnd) scrollToEnd(); // the bar takes some space
    }

    $("#sc-reply button").on("click", () => {
        setReply(null);
        $("#sc-text").trigger("focus");
    });

    // the first letter of a new message: is it an answer to something from another page?
    $("#sc-text").on("input", () => {
        if (!$("#sc-text").val()) return (isWriting = false);
        if (isWriting) return;
        isWriting = true; // guess only once, so "Not a reply" stays that way
        if (replyTo || editing) return;
        const messages = $("#sc-messages").children().toArray().map((row) => $(row).data("message"));
        const question = guessReply(messages, me.id, pageTopic());
        if (question) setReply(question);
    });

    function startEdit(message) {
        if ($("#sc-form").prop("hidden")) return; // you blocked this person
        if (!editing) draft = $("#sc-text").val(); // keep what they were writing
        editing = message;
        $("#sc-edit").prop("hidden", false);
        $("#sc-form button").text("Save");
        $("#sc-text").val(message.text);
        // show what it answers now, in the same bar as always
        setReply(
            message.replyToId ? { id: message.replyToId, sender: message.replySender, text: message.replyText } : null,
        );
        $("#sc-text").trigger("focus");
    }

    function stopEdit() {
        if (!editing) return;
        editing = null;
        isWriting = false;
        $("#sc-edit").prop("hidden", true);
        $("#sc-form button").text("Send");
        $("#sc-text").val(draft);
        setReply(null);
    }

    $("#sc-edit button").on("click", stopEdit);

    async function saveEdit(text) {
        const { id, chatId } = editing;
        const $send = $("#sc-form button").prop("disabled", true);
        try {
            const message = await client.edit(chatId, id, { text, replyToId: replyTo?.id ?? null });
            showStatus("");
            if (editing?.id === id) stopEdit();
            if (current?.id === chatId) updateMessage(message);
        } catch (error) {
            showError(error); // the text stays in the box, so the user can try again
        } finally {
            $send.prop("disabled", false);
        }
    }

    async function deleteMessage(message) {
        if (!confirm("Delete this message for both of you?")) return;
        try {
            const deleted = await client.remove(message.chatId, message.id);
            if (current?.id === message.chatId) updateMessage(deleted);
        } catch (error) {
            showError(error);
        }
    }
```

**In** `chat/small-chat.js`, **find:**

```js
        if (!text || $send.prop("disabled")) return;
```

**Replace with:**

```js
        if (!text || $send.prop("disabled")) return;
        if (editing) return saveEdit(text);
```

**In** `chat/small-chat.js`, **find:**

```js
            if ($("#sc-text").val().trim() === text) $("#sc-text").val("");
            if (replyTo?.id === replyToId) setReply(null);
            if (showAll || message.topic === pageTopic()) addMessage(message);
```

**Replace with:**

```js
            if (editing) draft = ""; // they pressed Edit while this was sending
            else {
                if ($("#sc-text").val().trim() === text) $("#sc-text").val("");
                if ((replyTo?.id ?? null) === replyToId) setReply(null);
                isWriting = false;
            }
            addMessage(message);
```

---

## Step 6: The final check

Run `bun run typecheck` and `bun run test` once more: **108 passed and 1 failed**. Then start `bun run dev` with two people, such as Luan and Mai, in two different browsers.

**The guess:**

- [ ] Mai writes from a lesson. Luan opens the full chat and types one letter. The bar above the box says "Reply to @mai", without a click.
- [ ] Luan sends the answer. Mai sees it in "This lesson".
- [ ] Mai writes from the lesson again. Luan types, presses **Not a reply**, and sends. Mai doesn't see that one in "This lesson".
- [ ] Luan writes one more message. Now there's no guess, because the conversation moved on.

**Fix it afterwards:**

- [ ] On the message that isn't in the lesson, Luan presses **Edit**, then **Reply** on Mai's question, then **Save**. It appears in Mai's "This lesson" without a reload.

**Edit and delete:**

- [ ] Luan has half a message in the box and edits another one. After **Save**, the half message is back.
- [ ] Mai answers a message with **Reply**, then Luan deletes that message. Mai's answer now shows "Message deleted" as the question.
- [ ] Mai has no **Edit** or **Delete** on Luan's messages.
- [ ] Edit and delete also work in the small chat, on a lesson and on the homepage.

This is a good moment to commit.

---

## Step 7: Put it online

This time the database changes, so the new columns must come **before** the new code. Run these one at a time, and continue only if there's no error:

```txt
bunx cf d1 migrations list 87b10016-ca2d-4cdf-bff9-da80564e334d
bunx cf d1 migrations apply 87b10016-ca2d-4cdf-bff9-da80564e334d
bunx cf deploy --dry-run
bun run deploy
```

**Check:**

1. The first command lists only `0005_chat_edit.sql`.
2. Online, send a message, edit it, and delete it.

The old code ignores the new columns, so the chat keeps working between the commands. Tell your friends to reload the page: an old page doesn't show edits.

---

## Common problems

| Problem | Fix |
|---|---|
| "Something went wrong", and the terminal says `no such column: m.edited_at` | You skipped `bun run db:local` in Step 1. Online, you skipped `migrations apply` in Step 7 |
| The page stays empty, and the console says `quoteText is not defined` or `startEdit is not defined` | A block in Step 4d or 5d/5e is missing |
| `does not provide an export named 'guessReply'` | The block in Step 3b is missing |
| The other person doesn't see the edit | They have an old page open. Reload it |
| "A message can only answer an older message" | You chose a message that came after yours. Choose the question |
| No guess | The newest message isn't about another page, or you were already writing when it arrived |

## Good to know

- **The guess can be wrong.** That's why you always see it, and why you can fix it afterwards.
- **Only your own message moves.** If Mai already answered your misplaced message, her answer stays where it is.
- **Deleted text can still be in a backup.** Cloudflare can restore a database to an earlier moment, for up to 30 days. After that it's really gone. And the other person may have read it already.
- **There's no time limit.** You can edit or delete a message from last month.

## Where to change things later

| To change | Look at |
|---|---|
| When the chat guesses a reply | `guessReply` in `chat/chat-client.js` |
| Allow edits only for a short time, such as one day | Add `AND created_at > ?` in `findMine` in `src/chat.ts`, but only for edit |
| The words "edited" and "Message deleted" | `messageRow` in `chat/chat.js` and `chat/small-chat.js` |
| Group chats | A group owner may want to delete messages of other people. That's one more rule in the delete route |
