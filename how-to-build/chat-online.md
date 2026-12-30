# How to put the chat online for your friends

Your chat works on your computer. In this guide you will create a real database, connect your app to it, and send your friends a link.

This guide continues from [chat-dm.md](chat-dm.md) and [chat-safety.md](chat-safety.md). Finish those first.

It's meant for **people you know**. For strangers, read [Before you open it to everyone](#before-you-open-it-to-everyone).

## The main idea

After this guide, you have **two separate copies** of everything:

```
   ON YOUR COMPUTER                       ONLINE
   bun run dev                            bun run deploy
        │                                      │
        ▼                                      ▼
   your app (localhost)                   your app (…workers.dev)
        │                                      │
        ▼                                      ▼
   local database                         online database
   (test messages)                        (your friends' messages)
```

The two databases never mix. You can test and break things on your computer, and your friends won't notice.

To get online, you need three things, in this order:

1. **The database**: an empty box at Cloudflare.
2. **The tables**: the shelves in the box. The same files in `migrations/` create them.
3. **The app**: your code, with the database's ID, so it knows which box to open.

The order matters. If the app goes online before the tables exist, the chat only shows errors.

### Words you will meet

| Word | Meaning |
|---|---|
| **Deploy** | Copy your app to Cloudflare, so everyone can open it |
| **Local** | On your computer |
| **Remote** or **online** | At Cloudflare |
| **Database ID** | A long code such as `1a2b3c4d-…` that says which database you mean |
| **Dry run** | A practice run. It checks everything but changes nothing |

### What it costs

Everything here works on Cloudflare's free plan. In December 2026, the free limits were:

| Per day | Free limit |
|---|---|
| Database rows read | 5 million |
| Database rows written | 100,000 |
| Requests to Durable Objects (the live connections) | 100,000 |

The database can hold 5 GB in total. That's plenty for a group of friends. If you reach a daily limit on the free plan, the chat shows errors until the next day (00:00 UTC). You don't get a surprise bill.

## Before you start

1. **Commit your work.** It's also a good moment to push it to GitHub, so you have a backup.
2. Run `bun run test`. You should see **71 passed and 1 failed** (the missing transcript for `34-br-pr-blends-2`).
3. You need a free Cloudflare account. You can create one at <https://dash.cloudflare.com/sign-up>.

---

## Step 1: Sign in to Cloudflare

**Run:**

```txt
bunx cf auth login
```

Your browser opens. Check that the code on the page is the same as in the terminal, and approve.

**Run:**

```txt
bunx cf auth whoami
```

**Check:** you see your own account.

Now look at what is already online.

**Run:**

```txt
bunx cf workers list
```

A "Worker" is an app at Cloudflare. Look for the name `fluency-flix-beta`.

- **It isn't in the list:** this will be your first deploy. Go on.
- **It is in the list:** your app is already online, without the chat. Step 7 **replaces** it with your new version. That's normal for an update, but people who use it now will see the change.

---

## Step 2: Create the database

**Run this only once:**

```txt
bunx cf d1 create --name fluency-flix-chat
```

This creates a real database in your account. It's empty and free.

The answer contains a line like this:

```json
"uuid": "1a2b3c4d-1111-2222-3333-444455556666"
```

**This is your database ID. Copy it.** You need it in the next steps. If you lose it, this command shows it again:

```txt
bunx cf d1 list
```

**Check:** `bunx cf d1 list` shows `fluency-flix-chat` **once**.

> **Is the ID a secret?** No. It only says *which* database, like a street address. To open it, someone also needs to be signed in to your Cloudflare account. So you can save it in your code and push it to GitHub.

---

## Step 3: Create the tables online

In every command below, replace `YOUR_DATABASE_ID` with your own ID.

First, ask which files still need to run.

**Run:**

```txt
bunx cf d1 migrations list YOUR_DATABASE_ID
```

You should see `0001_chat.sql` and `0002_chat_safety.sql`. Now run them.

**Run:**

```txt
bunx cf d1 migrations apply YOUR_DATABASE_ID
```

If it asks you to confirm, answer yes.

This is the online version of `bun run db:local`. It uses the same files, so both databases have exactly the same tables. It also remembers which files it already ran, so running it twice is safe.

> **Local or online?** `cf d1` commands work on the **online** database, unless you add `--local`. Before you press Enter on any `cf d1` command, remember that it's the real one.

**Run:**

```txt
bunx cf d1 query YOUR_DATABASE_ID --sql "SELECT name FROM sqlite_schema WHERE type = 'table'"
```

**Check:** the answer contains `users`, `chats`, `members`, `messages` and `blocks`. You may also see a few others, such as `d1_migrations`. Those are for Cloudflare.

---

## Step 4: Connect the app to the database

Now tell your app to use this database, but **only when it's online**.

**In** `cloudflare.config.ts`, **find:**

```ts
export default defineConfig({
```

**Replace with** (and put your own ID between the quotes):

```ts
// the online database; this ID is not a secret
const ONLINE_DATABASE_ID = "YOUR_DATABASE_ID";

export default defineConfig(({ mode }) => ({
```

**In** `cloudflare.config.ts`, **find:**

```ts
      DB: bindings.d1(),
```

**Replace with:**

```ts
      // online: the real database. On your computer: the local one, without an ID
      DB: bindings.d1(mode === "production" ? { id: ONLINE_DATABASE_ID } : {}),
```

**In** `cloudflare.config.ts`, **find** (the last two lines of the file):

```ts
  }),
});
```

**Replace with:**

```ts
  }),
}));
```

What changed? Before, the config was a fixed list of settings. Now it's a **function**: Cloudflare's tool tells it the `mode`, and it answers with the right settings.

| Command | `mode` | Database |
|---|---|---|
| `bun run dev` | `"development"` | local |
| `bun run deploy` | `"production"` | online |

> **This is better than the advice in chat-dm.md.** That guide says that after you add an ID, your computer uses a different, empty local database. With `mode`, that doesn't happen: you keep your test accounts and messages, and `bun run db:local` works as before.

---

## Step 5: Tell people how private it is

Your friends should know this *before* they write something personal. Messages are saved, and you, as the owner of the database, could read them.

**In** `chat/index.html`, **find:**

```html
        <button class="primary">Start chatting</button>
```

**Replace with:**

```html
        <p>Good to know: your messages are saved, and the owner of this site is able to read them. Each message also
            shows the page you sent it from. To have your messages deleted, ask the person who invited you.</p>
        <button class="primary">Start chatting</button>
```

Everyone sees this once, when they choose a username.

---

## Step 6: Practice first

**Run these one by one:**

```txt
bun run typecheck
bun run test
bunx cf deploy --dry-run
```

The last command builds your app and checks it, but sends nothing to Cloudflare.

**Check:**

- No type errors, and **71 passed and 1 failed**, as before.
- Near the end of the dry run you see `env.DB`, with **your database ID** next to it:

```txt
Binding                                        Resource
env.DB (1a2b3c4d-1111-2222-3333-444455556666)  D1 Database
```

**If the ID is missing or still says `YOUR_DATABASE_ID`, stop** and go back to Step 4. Without an ID, a real deploy would create a *second*, empty database without tables.

Then start `bun run dev` and open your chat. Your old test messages are still there. That shows that your computer still uses the local database.

This is a good moment to commit.

---

## Step 7: Go online

**Run:**

```txt
bun run deploy
```

If it asks for a `workers.dev` name, choose a short one. It becomes part of your address, and it's the same for all your apps.

At the end, you see your address. It looks like this:

```txt
https://fluency-flix-beta.YOUR-NAME.workers.dev
```

**Now take your own username, before you share the link:**

1. Open the address with `/chat/` at the end.
2. Sign in with your normal account. Accounts live at Firebase, not in your database, so the same email and password work here.
3. Choose your username, such as `luan`.

Do this first, because the online database is empty. Usernames from your computer don't exist there, so anyone could take yours.

**Check:** the page says "You are @luan" and "● Online".

---

## Step 8: Check it online

Use two accounts: a normal window and a private window. A phone is even better, because it tests a different device and connection.

- [ ] Both accounts choose a username and see the privacy note.
- [ ] Both say "● Online".
- [ ] A message appears on the other side without a reload.
- [ ] Block and Unblock work.
- [ ] Turn the phone's internet off, send it two messages, and turn it on again. Both arrive.
- [ ] The homepage and a lesson still work.

Your test accounts don't appear in anyone's list. Friends only find someone by typing the exact username.

---

## Step 9: Invite your friends

Send them this:

> Open **(your address)/chat/**, create an account, and choose a username. Then type **luan** and press **Chat**. Messages are saved, and I could read them in the database, so don't send passwords or anything very private.

### Keep strangers out

Anyone with the link can create an account. For a small group, you can close the door **after your friends have joined**:

1. Open the [Firebase console](https://console.firebase.google.com/) and choose your project.
2. Go to **Authentication**, then **Settings**, then **User actions**.
3. Turn off the option that lets people create accounts, and save.

From then on, people with an account can still sign in, but new people can't join. A new visitor sees "Something went wrong. Please try again." To add someone later, turn it on for a moment, or add the person yourself under **Authentication → Users**.

This setting is for your **whole Firebase project**. If other apps use the same project, nobody can create an account there either.

---

## Later: updating your app

### When you change only code

```txt
bun run test
bunx cf deploy --dry-run
bun run deploy
```

Friends who have the chat open keep the old page until they reload. Their live connection may drop for a moment and comes back by itself.

### When you also add a migration

**The database goes first, then the app.** New code needs the new tables, but old code usually doesn't mind an extra one.

```txt
bun run db:local
bun run test
bunx cf d1 migrations apply YOUR_DATABASE_ID
bun run deploy
```

Never change a migration file that already ran. Add a new one with the next number.

## Later: looking after your chat

Each of these works on the **online** database.

**How many people and messages are there?**

```txt
bunx cf d1 query YOUR_DATABASE_ID --sql "SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM messages) AS messages"
```

**A friend asks you to delete their messages.** This replaces the text of everything `mai` sent. The rows stay, so replies don't break:

```txt
bunx cf d1 query YOUR_DATABASE_ID --sql "UPDATE messages SET body = '(deleted)' WHERE sender_id = (SELECT id FROM users WHERE username = 'mai')"
```

**A friend wants to leave completely.** Delete the messages first, then the name:

```txt
bunx cf d1 query YOUR_DATABASE_ID --sql "UPDATE users SET username = 'deleted_1' WHERE username = 'mai'"
```

Then delete their account in the Firebase console, under **Authentication → Users**. Use `deleted_2` for the next person, because each username must be unique.

**Someone behaves badly.** Disable their account in the same place in Firebase. They may still be able to use the chat for up to an hour, until their current login expires.

**You made a mistake.** Cloudflare can take your database back to an earlier minute, up to 7 days ago on the free plan. **Everything after that minute is lost**, including new messages. Practice first with `--dry-run`:

```txt
bunx cf d1 time-travel restore YOUR_DATABASE_ID --timestamp 2026-12-30T10:00:00Z --dry-run
```

The `Z` means UTC time, not your local time. Remove `--dry-run` to really do it.

Because of this, deleted messages can still be brought back for 7 days. Be honest about that if a friend asks.

## Common problems

| Problem | Fix |
|---|---|
| "Something went wrong" on the chat page, but only online | The tables are probably missing. Do Step 3 again, and check that the ID in `cloudflare.config.ts` is the same one |
| `bunx cf d1 list` shows two databases for this app | A deploy without an ID created a second one. Check the ID in `cloudflare.config.ts`. Delete the other one only after you've checked that it has no messages |
| Your chats from your computer aren't online | That's correct. The two databases are separate |
| It says "○ Connecting..." all the time | Reload. If only one person has it, their network may block WebSockets. Try mobile data |
| The chat worked all day and now shows errors | You may have reached a free daily limit. Look at your usage in the Cloudflare dashboard |
| The lessons work, but signing in doesn't | Look at the Firebase console. Sign-in doesn't use your database |
| `cf` says you aren't signed in | Run `bunx cf auth login` again |

To see errors while they happen, run this and then use the chat. Stop it with Ctrl+C:

```txt
bunx cf observability tail --worker fluency-flix-beta
```

## Before you open it to everyone

For friends, this is enough. For strangers, you still need:

1. **A Report button**, or at least an email address on the page.
2. **A way for people to delete** their own messages and account, without asking you.
3. **A real privacy page**. Many countries have laws about saving people's messages.
4. **More limits.** Only sending and starting chats are limited now.
5. **Your own domain.** Cloudflare recommends `workers.dev` addresses only for personal and hobby projects.
