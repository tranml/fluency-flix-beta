# How to build: the small chat

In this guide you will put a small chat on the lesson page and the homepage. Friends can ask about a lesson while they watch it:

```
┌───────────────────────────────┬──────────────────────┐
│                               │ ← @mai   Full chat ✕ │
│                               │ [This lesson] [All 2]│
│            video              ├──────────────────────┤
│                               │ What does she say?   │
│                               │ at 1:03 · Reply      │
│                               │          "Break it!" │
├───────────────────────────────┤               Reply  │
│ transcript, buttons...        │ [Write...]   [Send]  │
└───────────────────────────────┴──────────────────────┘
```

- **This lesson** shows only messages about this lesson. **All messages** shows everything.
- A click on "at 1:03" jumps to that moment in the video.
- A notification about a lesson now opens **that lesson**, not the chat page.

This guide continues from [chat-push.md](chat-push.md). Finish that one first. You build everything on your computer, and it goes online only in the last step. The database doesn't change this time.

## The main idea

You already have the hard parts. The small chat is mostly a new "face" for them:

```
chat-client.js      talks to the server      (you have it)
push-client.js      notifications            (you have it)
      ▲                    ▲
      │                    │
   chat.js            small-chat.js          (new)
 the full page     a button and a panel for any page
```

`small-chat.js` doesn't know what a lesson is. Each page tells it two things: a **name** for the switch, such as "This lesson", and **where the user is now**. So the same file works on both pages, and on any page you add later.

### What stays only in the full chat

Choosing a username, starting a chat with a new person, blocking, notifications and older messages. The panel has a link to the full chat for those.

### When is a message "read" now?

This needs some thought. Imagine two unread messages from Mai:

```
105   "See you at 8?"           about: chat
106   "What does she say?"      about: this lesson
```

Luan opens **This lesson** and sees only 106. If the bookmark moved to 106, message 105 would count as read too, and Luan would never know about it.

So the page tells the server which topic it shows, and the server moves the bookmark only **up to the first unread message that is hidden**. Here it stays before 105. The switch then says **All messages (2)**, and one click shows both.

### The files

| File | Change |
|---|---|
| `src/chat.ts` | the bookmark rule above, and the address for each notification |
| `src/push.ts` | sends that address with the notification |
| `public/push-worker.js` | opens that address |
| `chat/small-chat.js`, `chat/small-chat.css` | new: the small chat |
| `chat/chat-client.js`, `chat/chat.js` | small changes |
| `watch/index.html`, `watch/watch.js` | use the small chat, and start a video at a given time |
| `index.html`, `home.js` | use the small chat |
| `test/chat.test.ts` | new tests |

## Before you start

1. **Commit your work.**
2. Run `bun run test`. You should see **93 passed and 1 failed** (the missing transcript for `34-br-pr-blends-2`).

---

## Step 1: The server

### 1a. The bookmark stops before hidden messages

**In** `src/chat.ts`, **find:**

```ts
// "I have read everything up to this message": { lastId: 105 }
```

**Replace with:**

```ts
// "I have read everything up to this message": { lastId: 105 }
// with a filter on, the page also says which topic it shows: { lastId: 105, topic: "home" }
```

**In** `src/chat.ts`, **find:**

```ts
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
```

**Replace with:**

```ts
    const topic = typeof body.topic === 'string' ? body.topic : null

    // the first unread message that the filter hides, if there is one
    const hidden =
        topic &&
        (await env.DB.prepare(
            `SELECT MIN(m.id) AS id FROM messages AS m
     JOIN members ON members.chat_id = m.chat_id AND members.user_id = ?
     WHERE m.chat_id = ? AND m.id > members.last_read_id AND m.sender_id <> ? AND m.topic <> ?`,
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
```

The full chat page doesn't send a `topic`, so nothing changes there.

### 1b. The address of each message

**In** `src/chat.ts`, **find:**

```ts
import { findPlaylist, findVideo } from './library'
```

**Replace with:**

```ts
import { findPlaylist, findVideo, playlists } from './library'
```

**In** `src/chat.ts`, **find:**

```ts
// ?before=ID gives older messages, ?after=ID gives newer ones, ?topic=... filters
```

**Replace with:**

```ts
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
```

It uses the **topic**, not the source. If Luan asks about a lesson and Mai answers from the full chat, the source is "chat", but the topic is still the lesson. So a click on Mai's answer brings Luan back to the lesson.

**In** `src/chat.ts`, **find:**

```ts
    waitUntil(notify(message).catch(console.error)) // waits 3 seconds, then sends notifications
```

**Replace with:**

```ts
    // waits 3 seconds, then sends notifications
    waitUntil(notify({ ...message, url: pageUrl(row) }).catch(console.error))
```

**In** `src/push.ts`, **find:**

```ts
type Device = { endpoint: string; p256dh: string; auth: string }
```

**Replace with:**

```ts
type Device = { endpoint: string; p256dh: string; auth: string }

// what the service worker gets
type Push = { chatId: number; topic: string; url: string; title: string; body: string }
```

**In** `src/push.ts`, **find:**

```ts
export async function notify(message: { id: number; chatId: number; senderId: string; sender: string }) {
```

**Replace with:**

```ts
export async function notify(message: {
    id: number
    chatId: number
    senderId: string
    sender: string
    topic: string
    url: string // the page that a click opens
}) {
```

**In** `src/push.ts`, **find:**

```ts
                chatId: message.chatId,
                title: `@${message.sender}`,
```

**Replace with:**

```ts
                chatId: message.chatId,
                topic: message.topic,
                url: message.url,
                title: `@${message.sender}`,
```

**In** `src/push.ts`, **find:**

```ts
async function send(device: Device, data: { chatId: number; title: string; body: string }) {
```

**Replace with:**

```ts
async function send(device: Device, data: Push) {
```

One notification can stand for several messages. It opens the page of the **newest** one.

### 1c. Test it

One old test checks the notification exactly, so it needs the new parts.

**In** `test/chat.test.ts`, **find:**

```ts
        expect(await open(pushes[0])).toEqual({ chatId: chat, title: '@tom', body: 'New message' })
```

**Replace with:**

```ts
        expect(await open(pushes[0])).toEqual({
            chatId: chat, topic: 'chat', url: `/chat/?open=${chat}`, title: '@tom', body: 'New message',
        })
```

**In** `test/chat.test.ts`, **find:**

```ts
    it('is signed with our key', async () => {
```

**Replace with:**

```ts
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
```

**In** `test/chat.test.ts`, **find:**

```ts
    it('refuses strangers and bad data', async () => {
        expect((await read('id-john', 1)).status).toBe(404)
```

**Replace with:**

```ts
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
```

**Run:**

```txt
bun run typecheck
bun run test
```

**Check:** you see **95 passed and 1 failed** (the same missing transcript).

---

## Step 2: Open the right page, at the right time

### 2a. The service worker

**In** `public/push-worker.js`, **find:**

```js
    const { chatId, title, body } = event.data.json();
```

**Replace with:**

```js
    const { chatId, topic, url, title, body } = event.data.json();
```

**In** `public/push-worker.js`, **find:**

```js
            data: { chatId },
```

**Replace with:**

```js
            data: { chatId, topic, url },
```

**In** `public/push-worker.js`, **find:**

```js
    event.waitUntil(openChat(event.notification.data.chatId));
```

**Replace with:**

```js
    event.waitUntil(openChat(event.notification.data));
```

**In** `public/push-worker.js`, **find:**

```js
async function openChat(chatId) {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const page = pages.find((page) => new URL(page.url).pathname === "/chat/");
    if (!page) return self.clients.openWindow(`/chat/?open=${chatId}`);
    page.postMessage({ openChat: chatId });
    return page.focus();
}
```

**Replace with:**

```js
async function openChat({ chatId, topic, url = `/chat/?open=${chatId}` }) {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const wanted = new URL(url, self.location.origin);
    // the same page, and for lessons also the same lesson
    const page = pages.find(({ url }) => {
        const { pathname, searchParams } = new URL(url);
        return pathname === wanted.pathname && searchParams.get("slug") === wanted.searchParams.get("slug");
    });
    if (!page) return self.clients.openWindow(url);
    page.postMessage({ openChat: chatId, topic });
    return page.focus();
}
```

### 2b. Start a lesson at a given time

A message remembers the time in the video. Now a link can use it: `/watch/?playlist=unit-34&slug=34-br-pr-blends-1&t=63` starts at 1:03.

**In** `watch/watch.js`, **find:**

```js
const slug = params.get("slug");
```

**Replace with:**

```js
const slug = params.get("slug");
let startAt = Number(params.get("t")) || null; // a link to a moment in the video, in seconds
```

**In** `watch/watch.js`, **find:**

```js
  if (!checkResume) return;
  checkResume = false;
```

**Replace with:**

```js
  if (!checkResume) return;
  checkResume = false;

  // the link wins over the saved position, but only for its own video
  const linkTime = currentItem.slug === slug ? startAt : null;
  startAt = null;
  if (linkTime !== null && linkTime < video.duration) {
    video.currentTime = linkTime;
    scrollToLine(linkTime);
    return;
  }
```

The full chat has an "Open lesson" link. Let it use the time too.

**In** `chat/chat.js`, **find:**

```js
        const lesson = new URLSearchParams({ playlist: message.playlist, slug: message.video });
```

**Replace with:**

```js
        const lesson = new URLSearchParams({ playlist: message.playlist, slug: message.video });
        if (message.time) lesson.set("t", message.time);
```

---

## Step 3: The small chat

### 3a. Tell the server which topic we show

**In** `chat/chat-client.js`, **find:**

```js
    markRead: (chatId, lastId) => api(`/chats/${chatId}/read`, { lastId }),
```

**Replace with:**

```js
    // topic: only if the page shows one topic and hides the others
    markRead: (chatId, lastId, topic) => api(`/chats/${chatId}/read`, { lastId, topic }),
```

### 3b. How it looks

Every name starts with `sc-` (small chat), so nothing here can change the rest of the page.

**Create** `chat/small-chat.css`:

```css
/* room at the end of the page, so the button never covers anything */
body:not(.focus-mode) {
    padding-bottom: 88px;
}

/* hidden things stay hidden, also on a page without its own rule for that */
[id^="sc-"][hidden] {
    display: none !important;
}

#sc-toggle,
#sc-panel {
    --sc-primary: #086bff;
    --sc-bg: #0a1530;
    --sc-raised: #102653;
    --sc-border: #19376b;
    --sc-text: #f4f7ff;
    --sc-muted: #a8b6d3;
    position: fixed;
    right: 16px;
    z-index: 10;
    box-sizing: border-box;
    font-family: Inter, system-ui, sans-serif;
    font-size: 16px;
    color: var(--sc-text);
    color-scheme: dark;
}

#sc-toggle {
    bottom: 16px;
    min-height: 48px;
    margin: 0;
    padding: 8px 18px;
    border: 0;
    border-radius: 24px;
    background: var(--sc-primary);
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 4px 16px rgb(0 0 0 / 30%);
}

#sc-toggle b {
    margin-left: 6px;
    padding: 2px 8px;
    border-radius: 12px;
    background: #fff;
    color: #0645c8;
    font-size: 13px;
}

#sc-panel {
    bottom: 16px;
    display: flex;
    flex-direction: column;
    width: 360px;
    height: min(560px, 100dvh - 32px);
    overflow: hidden;
    border: 1px solid var(--sc-border);
    border-radius: 16px;
    background: var(--sc-bg);
    box-shadow: 0 8px 32px rgb(0 0 0 / 40%);
}

#sc-panel button,
#sc-panel textarea {
    min-width: 0;
    min-height: 44px;
    margin: 0;
    padding: 8px 12px;
    border: 1px solid var(--sc-border);
    border-radius: 12px;
    background: none;
    color: inherit;
    font: inherit;
}

#sc-panel button {
    cursor: pointer;
}

#sc-panel button.sc-primary {
    border-color: var(--sc-primary);
    background: var(--sc-primary);
    font-weight: 600;
}

#sc-panel button:disabled {
    opacity: 0.6;
    cursor: default;
}

#sc-panel a {
    color: #00d4ff;
}

#sc-toggle:focus-visible,
#sc-panel :focus-visible {
    outline: 2px solid #00d4ff;
    outline-offset: 2px;
}

.sc-bar,
#sc-form {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px;
    border-bottom: 1px solid var(--sc-border);
}

.sc-bar h2,
.sc-bar span {
    flex: 1;
    min-width: 0;
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 16px;
}

.sc-bar #sc-here,
.sc-bar #sc-all {
    flex: 1;
    font-size: 14px;
}

.sc-bar button[aria-pressed="true"] {
    border-color: var(--sc-primary) !important;
    background: var(--sc-raised) !important;
}

#sc-status {
    margin: 0;
    padding: 8px 12px;
    color: var(--sc-muted);
}

#sc-status:empty {
    display: none;
}

#sc-chats,
#sc-messages {
    flex: 1;
    min-height: 0;
    margin: 0;
    padding: 8px;
    overflow-y: auto;
    list-style: none;
}

#sc-chats li {
    margin: 0 0 4px;
}

#sc-chats button {
    display: flex;
    justify-content: space-between;
    width: 100%;
    text-align: left;
}

#sc-chats b {
    padding: 0 8px;
    border-radius: 12px;
    background: var(--sc-primary);
    font-size: 13px;
    line-height: 24px;
}

#sc-open {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
}

#sc-messages li {
    width: fit-content;
    max-width: 85%;
    box-sizing: border-box;
    margin: 0 0 8px;
    padding: 8px 12px;
    border-radius: 16px;
    background: var(--sc-raised);
}

#sc-messages li.sc-mine {
    margin-left: auto;
    background: #0645c8;
}

#sc-messages p {
    margin: 0;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    line-height: 1.5;
}

#sc-messages .sc-quote {
    padding-left: 8px;
    border-left: 3px solid #00d4ff;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 14px;
}

.sc-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 12px;
    font-size: 13px;
    color: #d5def2;
}

#sc-panel .sc-meta button {
    min-height: 28px;
    padding: 0;
    border: 0;
    text-decoration: underline;
}

#sc-panel .sc-meta a {
    color: inherit;
}

#sc-form {
    align-items: flex-end;
    border: 0;
    border-top: 1px solid var(--sc-border);
}

#sc-text {
    flex: 1;
    resize: none;
}

/* phones: the lower part of the screen, so the video stays visible */
@media (max-width: 700px) {
    #sc-panel {
        right: 0;
        bottom: 0;
        width: 100%;
        height: 60dvh;
        border-radius: 16px 16px 0 0;
    }
}

/* in transcript focus on a phone, the speed buttons are at the bottom */
@media (max-width: 800px) {
    .focus-mode #sc-toggle {
        bottom: 84px;
    }
}
```

### 3c. What it does

**Create** `chat/small-chat.js`:

```js
// A small chat for any page: a button in the corner that opens a panel.
// The page needs jQuery and small-chat.css.
import { auth } from "/firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import { createChatClient, errorText } from "/chat/chat-client.js";
import { closeNotification } from "/chat/push-client.js";

const HTML = `
<button type="button" id="sc-toggle" hidden>💬 Chat<b hidden></b></button>
<section id="sc-panel" aria-label="Small chat" hidden>
    <div class="sc-bar">
        <button type="button" id="sc-back" aria-label="All chats">←</button>
        <h2 id="sc-title"></h2>
        <a id="sc-full" target="_blank">Full chat</a>
        <button type="button" id="sc-close" aria-label="Close chat">✕</button>
    </div>
    <p id="sc-status" role="status"></p>
    <ul id="sc-chats"></ul>
    <div id="sc-open" hidden>
        <div class="sc-bar">
            <button type="button" id="sc-here"></button>
            <button type="button" id="sc-all"></button>
        </div>
        <ol id="sc-messages" role="log" aria-label="Messages"></ol>
        <div class="sc-bar" id="sc-reply" hidden>
            <span></span>
            <button type="button">Cancel</button>
        </div>
        <form id="sc-form">
            <textarea id="sc-text" rows="1" maxlength="4000" placeholder="Write a message..." aria-label="Message"></textarea>
            <button class="sc-primary">Send</button>
        </form>
    </div>
</section>`;

// 63 → "1:03"
const formatTime = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

const countText = (count) => (count > 99 ? "99+" : String(count));

// name: the text of the switch, such as "This lesson"
// getSource: where the user is now, such as { page: "home" }, or null if we don't know yet
// onTime: what to do when someone clicks on a time in this lesson
export function startSmallChat({ name, getSource, onTime }) {
    let me = null; // { id, username }
    let chats = [];
    let current = null; // the open chat: { id, title }
    let showAll = false; // false: only messages about this page
    let replyTo = null; // the message we are answering
    let unsent = null; // the last message that we tried to send
    let readUpTo = 0; // the last message that we told the server about
    let loadNumber = 0; // ignores slow answers for something the user already left
    let listNumber = 0;
    let listTimer;

    $("body").append(HTML);
    $("#sc-here").text(name);
    const scroller = $("#sc-messages")[0];

    // the topic of this page: "home" or "watch:<video slug>"
    function pageTopic() {
        const source = getSource();
        if (!source) return null;
        return source.page === "watch" ? `watch:${source.video}` : source.page;
    }

    const client = createChatClient({
        getSource,
        async onMessage(message) {
            if (message.chatId === current?.id && (showAll || message.topic === pageTopic())) {
                const wasAtEnd = isAtEnd();
                addMessage(message);
                if (wasAtEnd) scrollToEnd(); // don't move someone who is reading old messages
                await markRead(); // first this, then the list, so no number flashes
            }
            refreshChatsSoon();
        },
        onConnection(isOnline) {
            if (!isOnline) return;
            refreshChatsSoon();
            if (current) loadMessages(); // maybe we missed something
        },
    });

    const showStatus = (text) => $("#sc-status").text(text);

    function showError(error) {
        showStatus(errorText(error));
        console.error(error);
    }

    /* ---------- start ---------- */

    // a click on a notification opened this page: ?chat=5
    const url = new URL(location.href);
    const linkedChat = Number(url.searchParams.get("chat"));
    if (linkedChat) {
        url.searchParams.delete("chat"); // so a reload doesn't open it again
        history.replaceState(null, "", url);
    }

    onAuthStateChanged(auth, async (user) => {
        if (me && me.id !== user?.uid) return location.reload(); // logged out, or another account
        if (me || !user) return;
        try {
            me = await client.me();
            $("#sc-toggle").prop("hidden", false);
            if (!me.username) return showStatus("Open the full chat first, and choose a username there.");
            client.connect();
            await loadChats();
            if (linkedChat) openById(linkedChat);
        } catch (error) {
            console.error(error); // the page still works without the chat
        }
    });

    // a click on a notification while this page was already open
    navigator.serviceWorker?.addEventListener("message", ({ data }) => {
        if (data.openChat && me?.username) openById(data.openChat, data.topic !== pageTopic());
    });

    /* ---------- the panel ---------- */

    function openPanel(isOpen) {
        $("#sc-panel").prop("hidden", !isOpen);
        $("#sc-toggle").prop("hidden", isOpen);
        if (!isOpen) return $("#sc-toggle").trigger("focus");
        $("#sc-close").trigger("focus");
        if (current) {
            scrollToEnd();
            markRead();
        }
    }

    $("#sc-toggle").on("click", () => openPanel(true));
    $("#sc-close").on("click", () => openPanel(false));
    $("#sc-panel").on("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation(); // Escape also ends transcript focus; one thing at a time
        openPanel(false);
    });

    /* ---------- the list of chats ---------- */

    // many messages can arrive together; load the list once for all of them
    function refreshChatsSoon() {
        clearTimeout(listTimer);
        listTimer = setTimeout(() => loadChats().catch(console.error), 200);
    }

    async function loadChats() {
        const thisList = ++listNumber;
        const list = await client.chats();
        if (thisList !== listNumber) return; // a newer list is on its way
        chats = list;
        showChats();
    }

    function showChats() {
        const total = chats.reduce((sum, chat) => sum + chat.unread, 0);
        $("#sc-toggle b").prop("hidden", !total).text(countText(total));

        $("#sc-chats")
            .empty()
            .append(
                chats.map((chat) =>
                    $("<li>").append(
                        $("<button>", { type: "button" })
                            .append(
                                $("<span>", { text: `@${chat.title}` }),
                                chat.unread ? $("<b>", { text: countText(chat.unread) }) : null,
                            )
                            .on("click", () => openChat(chat)),
                    ),
                ),
            );

        // "All messages (2)": something is waiting that "This lesson" doesn't show
        const unread = chats.find((chat) => chat.id === current?.id)?.unread;
        $("#sc-all").text(unread && !showAll ? `All messages (${countText(unread)})` : "All messages");
        showBar();
    }

    // the title, and which parts of the panel are visible
    function showBar() {
        $("#sc-title").text(current ? `@${current.title}` : "Chats");
        $("#sc-full").attr("href", current ? `/chat/?open=${current.id}` : "/chat/");
        $("#sc-back, #sc-open").prop("hidden", !current);
        $("#sc-chats").prop("hidden", !!current);
        $("#sc-here").attr("aria-pressed", String(!showAll));
        $("#sc-all").attr("aria-pressed", String(showAll));
        if (me?.username && !current) showStatus(chats.length ? "" : "No chats yet. Start one in the full chat.");
    }

    $("#sc-back").on("click", () => {
        current = null;
        loadNumber++;
        showChats();
    });

    /* ---------- the conversation ---------- */

    function openChat(chat, all = false) {
        if (current?.id !== chat.id) $("#sc-text").val(""); // don't send a draft to the wrong person
        current = chat;
        showTopic(all);
    }

    function openById(id, all = false) {
        const chat = chats.find((chat) => chat.id === id);
        if (!chat) return;
        openPanel(true);
        openChat(chat, all);
    }

    // switch between "This lesson" and "All messages"
    function showTopic(all) {
        showAll = all;
        readUpTo = 0;
        setReply(null);
        $("#sc-messages").empty();
        showChats();
        loadMessages();
    }

    $("#sc-here").on("click", () => showTopic(false));
    $("#sc-all").on("click", () => showTopic(true));

    async function loadMessages() {
        const topic = pageTopic();
        if (!showAll && !topic) return; // the lesson isn't ready; pageChanged() will call us
        const thisLoad = ++loadNumber;
        try {
            const page = await client.messages(current.id, showAll ? {} : { topic });
            if (thisLoad !== loadNumber) return;
            const wasAtEnd = isAtEnd();
            page.messages.forEach(addMessage);
            $("#sc-form").prop("hidden", page.blocked);
            if (page.blocked) showStatus("You blocked this person. You can change that in the full chat.");
            else showStatus(page.messages.length ? "" : "No messages here yet. Write the first one!");
            if (wasAtEnd) scrollToEnd();
            await markRead();
        } catch (error) {
            if (thisLoad === loadNumber) showError(error);
        }
    }

    // "at 1:03": jumps in this lesson, or links to another one
    function placeOf(message) {
        if (message.source !== "watch") return null;
        const text = message.time === null ? message.sourceTitle : `at ${formatTime(message.time)}`;
        const isHere = `watch:${message.video}` === pageTopic();
        if (isHere && message.time !== null && onTime)
            return $("<button>", { type: "button", text }).on("click", () => onTime(message.time));
        if (isHere) return null;

        const lesson = new URLSearchParams({ playlist: message.playlist, slug: message.video });
        if (message.time) lesson.set("t", message.time);
        return $("<a>", { href: `/watch/?${lesson}`, text: message.sourceTitle });
    }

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
        const next = rows.find((row) => Number(row.dataset.id) > message.id);
        if (next) messageRow(message).insertBefore(next);
        else $("#sc-messages").append(messageRow(message));
        if ($("#sc-form").is(":visible")) showStatus("");
    }

    const isAtEnd = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
    const scrollToEnd = () => (scroller.scrollTop = scroller.scrollHeight);

    // move my bookmark, if the newest messages are really on the screen
    async function markRead() {
        const lastId = Number($("#sc-messages").children().last().attr("data-id") ?? 0);
        const isLooking = !document.hidden && $("#sc-messages").is(":visible") && isAtEnd();
        if (!isLooking || lastId <= readUpTo) return;

        readUpTo = lastId;
        closeNotification(current.id).catch(console.error);
        try {
            await client.markRead(current.id, lastId, showAll ? undefined : pageTopic());
            refreshChatsSoon();
        } catch (error) {
            readUpTo = 0; // try again the next time something happens
            console.error(error);
        }
    }

    $("#sc-messages").on("scroll", markRead);

    // the user came back to this tab
    document.addEventListener("visibilitychange", () => {
        if (document.hidden || !me?.username) return;
        markRead();
        refreshChatsSoon();
    });

    /* ---------- sending ---------- */

    function setReply(message) {
        replyTo = message;
        $("#sc-reply").prop("hidden", !message);
        if (!message) return;
        $("#sc-reply span").text(`Reply to @${message.sender}: ${message.text}`);
        $("#sc-text").trigger("focus");
    }

    $("#sc-reply button").on("click", () => setReply(null));

    $("#sc-form").on("submit", async (event) => {
        event.preventDefault();
        const $send = $("#sc-form button");
        const text = $("#sc-text").val().trim();
        if (!text || $send.prop("disabled")) return;

        const chat = current;
        const replyToId = replyTo?.id ?? null;

        // same message as the failed one? then use the same ID, so it's saved only once
        const isRetry = unsent?.chatId === chat.id && unsent.text === text && unsent.replyToId === replyToId;
        if (!isRetry) unsent = { chatId: chat.id, text, replyToId, clientId: crypto.randomUUID() };

        $send.prop("disabled", true);
        try {
            const message = await client.send(chat.id, unsent);
            unsent = null;
            if (current?.id !== chat.id) return; // the user opened another chat meanwhile
            if ($("#sc-text").val().trim() === text) $("#sc-text").val("");
            if (replyTo?.id === replyToId) setReply(null);
            if (showAll || message.topic === pageTopic()) addMessage(message);
            scrollToEnd();
        } catch (error) {
            showError(error); // the text stays in the box, so the user can try again
        } finally {
            $send.prop("disabled", false);
        }
    });

    // Enter sends, Shift+Enter makes a new line
    $("#sc-text").on("keydown", (event) => {
        // isComposing: the keyboard is still building a letter, for example in Vietnamese
        if (event.key !== "Enter" || event.shiftKey || event.originalEvent.isComposing) return;
        event.preventDefault();
        $("#sc-form").trigger("submit");
    });

    showBar();

    return {
        // the page calls this when the user goes to another lesson without a reload
        pageChanged() {
            if (current && !showAll) showTopic(false);
        },
    };
}
```

If you know `chat.js`, most of this looks familiar. These parts are new:

- **`pageTopic()`** asks the page where the user is, *every time*. On the lesson page you can change the video without a reload, so an old answer would be wrong.
- **`showTopic()`** is the switch between "This lesson" and "All messages".
- **`placeOf()`** makes "at 1:03". In the open lesson it's a button that jumps. For another lesson it's a link.

---

## Step 4: The lesson page

**In** `watch/index.html`, **find:**

```html
  <title>Watch | FLUENCY FLIX BETA</title>
```

**Replace with:**

```html
  <title>Watch | FLUENCY FLIX BETA</title>
  <link rel="stylesheet" href="/chat/small-chat.css" />
```

**In** `watch/watch.js`, **find:**

```js
import { turnOffPush } from "/chat/push-client.js";
```

**Replace with:**

```js
import { turnOffPush } from "/chat/push-client.js";
import { startSmallChat } from "/chat/small-chat.js";
```

**In** `watch/watch.js`, **find:**

```js
  $("#focus-title").text(item.title ?? item.slug);
```

**Replace with:**

```js
  $("#focus-title").text(item.title ?? item.slug);
  smallChat.pageChanged();
```

**In** `watch/watch.js`, **find:**

```js
$("#log-out").on("click", async () => {
```

**Replace with:**

```js
// ---------- small chat ----------

const smallChat = startSmallChat({
  name: "This lesson",
  getSource: () =>
    currentItem && {
      page: "watch",
      playlist,
      video: currentItem.slug,
      time: video.currentTime >= 1 ? video.currentTime : null, // not started yet: no time
    },
  onTime(time) {
    $video.off(".range"); // stop the clip they were practicing
    video.currentTime = time;
    play();
    scrollToLine(time);
  },
});

$("#log-out").on("click", async () => {
```

**Check:** start `bun run dev` and open a lesson. A blue **💬 Chat** button is in the corner. Write to someone, and the message says "at" and the time in the video.

---

## Step 5: The homepage

The same small chat, with only a few lines.

**In** `index.html`, **find:**

```html
  <title>FLUENCY FLIX BETA</title>
```

**Replace with:**

```html
  <title>FLUENCY FLIX BETA</title>
  <link rel="stylesheet" href="/chat/small-chat.css" />
```

**In** `home.js`, **find:**

```js
import { turnOffPush } from "/chat/push-client.js";
```

**Replace with:**

```js
import { turnOffPush } from "/chat/push-client.js";
import { startSmallChat } from "/chat/small-chat.js";
```

**In** `home.js`, **find:**

```js
$("#log-out").on("click", async () => {
```

**Replace with:**

```js
startSmallChat({ name: "This page", getSource: () => ({ page: "home" }) });

$("#log-out").on("click", async () => {
```

That's the reward for keeping `small-chat.js` separate: a new page needs one import, one stylesheet and one call.

---

## Step 6: The final check

Run `bun run typecheck` and `bun run test` once more: **95 passed and 1 failed**. Then start `bun run dev` with two people, such as Luan and Mai, in two different browsers.

**On a lesson:**

- [ ] Luan plays the video for a while, opens the small chat, and writes to Mai. The message says "at" and the time.
- [ ] Mai opens the same lesson and the chat with Luan. Mai clicks the time, and the video jumps there.
- [ ] Mai answers from the **full chat**, with **Reply**. Luan sees the answer in "This lesson", without a reload.
- [ ] Mai writes a normal message in the full chat, without Reply. Luan doesn't see it in "This lesson", but the switch says **All messages (1)**.
- [ ] Luan clicks **All messages**. The message is there, and the number disappears.
- [ ] Luan clicks another video in the playlist. "This lesson" now shows only messages about the new video.
- [ ] Luan closes the panel. Mai writes. The 💬 button shows a number.
- [ ] Luan turns on **Focus on transcript**, and opens and closes the chat. **Esc** in the chat closes only the chat.

**On the homepage:**

- [ ] The small chat works, and logging out removes it.

**Notifications** (turn them on for Luan in the full chat):

- [ ] Luan closes all pages of the site. Mai writes from a lesson. Luan clicks the notification, and **that lesson** opens with the chat.
- [ ] The same with a message from the full chat: the full chat opens.

This is a good moment to commit.

---

## Step 7: Put it online

The database didn't change, and Cloudflare already has your push key. So this time it's only:

```txt
bunx cf deploy --dry-run
bun run deploy
```

**Check:** open a lesson online, and send a message from the small chat.

Tell your friends to reload the page. If a notification still opens the full chat, the browser has the old service worker. It updates by itself soon after they open the site.

---

## Common problems

| Problem | Fix |
|---|---|
| No 💬 button | Look at the browser's console. Did you add the import *and* the `startSmallChat` call? |
| The button is there, but it looks wrong | The stylesheet line in the HTML file is missing |
| "Open the full chat first" | This account has no username yet. Choose one at `/chat/`, then reload |
| `smallChat is not defined`, or "Cannot access 'smallChat'" | The block in Step 4 is missing, or it isn't above `$("#log-out")` |
| "Unknown source" when you send | The lesson is still loading, or the address has a wrong playlist. Try again when the video is there |
| My message isn't in "This lesson" | You answered a message about something else with Reply. An answer stays with its question. Look in "All messages" |
| The number doesn't disappear | Something is unread in "All messages". That's on purpose: see "When is a message read now?" |

## Good to know

- **A message shows the time only if the video has started.** It's the time when you press Send, not when you start typing. Pause the video before you write a question.
- **"All messages" on a lesson page:** what you write there is still about the lesson, because you wrote it on that page.
- **Friends can see where you wrote from**, as before. The note on the username page already tells them.

## Where to change things later

| To change | Look at |
|---|---|
| Colors and size | `chat/small-chat.css` |
| Put it on another page, such as statistics | Allow the new page name in `readSource` and `topicTitle` in `src/chat.ts`, and in the `CHECK` of the `source` column (that needs a new migration). Then do the same as in Step 5 |
| Which page a notification opens | `pageUrl` in `src/chat.ts` |
| "All messages" as the first view | `all = false` in `openChat` in `chat/small-chat.js` |
