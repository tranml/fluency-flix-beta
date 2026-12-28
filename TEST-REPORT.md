# Test report

2026-12-28

Vitest is set up, and 32 of 36 tests pass. The 4 failures are content mistakes in `src/data/`, not bugs in the app code. None has been fixed yet.

`bun run typecheck` also fails, with 6 errors in `src/library.ts`. Problems 1 and 2 below cause them, and they were there before the tests were added.

## Problems to fix

| # | Problem | Where | Effect today |
|---|---|---|---|
| 1 | Stray category row | `library.json`, line 194 | Console warning; `typecheck` fails |
| 2 | Missing `position` | `library.json`, line 231 | `typecheck` fails |
| 3 | Duplicate clip ID | `library.json`, lines 124 and 148 | None |
| 4 | Missing transcript | `transcripts/34-br-pr-blends-2.json` | Video shows no transcript |

### 1. Stray category row

`category_playlists` should only link categories to playlists, but one row is a copy of the "This American Life" category:

```json
{
    "slug": "this-american-life",
    "title": "This American Life"
}
```

The app skips it. The category is already defined in `categories` and has its own correct link row, so nothing is lost by removing this one.

**Fix:** delete the row.

### 2. Missing `position`

The `playlist_videos` row for `787-1-prologue` has no `position`. This is harmless while "Baby's First Christmas" has one video. Once you add a second, the playlist order would be unreliable.

**Fix:** add `"position": 1`.

### 3. Duplicate clip ID

Two clips have ID `8`:

- Ticket on the Train: "3. Then, to top it off, he locked his keys in his car."
- Die Hard: "Glass? Who gives a shit about glass?"

The app doesn't use clip IDs yet. A future feature that does, such as saving progress per clip, would mix these two up.

**Fix:** change the Die Hard clip to `10`, the next free ID.

### 4. Missing transcript

`34-br-pr-blends-2` has a subtitle file with 60 cues, but it was never converted to JSON.

**Fix:** run

```sh
node scripts/srt-to-json.mjs subtitles/34-br-pr-blends-2.srt
```

## After the fixes

All 36 tests should pass, and the 6 type errors should be gone. To confirm:

```sh
bun run test
bun run typecheck
```

Use `bun run test`, not `bun test`, which starts Bun's own test runner instead of Vitest.

## What the tests cover

- **API** (`test/api.test.ts`): every route, 404 responses, and sign-in, including expired, malformed and wrongly signed tokens.
- **Content** (`test/library.test.ts`): unique IDs and slugs, links between lists, clip times, and transcripts.

**Not covered:**

- The browser code: `home.js`, `watch/watch.js`, `stats/stats.js` and `firebase.js`. This includes playing-time tracking.
- The subtitle converter, `scripts/srt-to-json.mjs`.
- The real Cloudflare runtime and Google's live sign-in keys. Tests run in Node with a test key.
- Whether the video and audio URLs work.
