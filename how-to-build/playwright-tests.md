# How to build: browser tests with Playwright

In this guide you will teach the computer to do most of the Step 5 checklist from [transcript-focus-mode.md](transcript-focus-mode.md). Playwright opens a real Chrome, clicks and scrolls like a user, and tells you what works.

At the end, one command runs 12 tests in about 10 seconds:

```txt
bun run test:e2e
```

"e2e" means "end to end": testing the whole page, the way a user sees it.

**Vitest or Playwright?** Keep both. Vitest checks your data and API without a browser. Playwright checks the page in a browser.

## The main idea

Your page needs a login, an API and a video. A test should not depend on your real password or a slow download, so we give the page **fakes**:

| Real thing | Fake in the tests |
|---|---|
| Firebase login | a test user who is always logged in |
| `/api/...` answers | a small playlist and a 60-line transcript |
| The movie | a small, plain blue video |

The HTML, CSS and `watch.js` are your real files. Those are what we want to test.

## Before you start

- Commit your work.
- You need Google Chrome and `ffmpeg`. Both are already on your computer.
- You need the internet, because the page loads jQuery from a website.

You will make these files:

```
playwright.config.js     settings
e2e/
  test-video.mp4         the small video
  fakes.js               the fake login and API
  focus.spec.js          the tests
```

---

## Step 1: Install Playwright

```txt
bun add -d @playwright/test
```

`-d` means "only for development". It isn't part of your website.

Open `package.json` and find:

```json
    "test:watch": "vitest"
```

Replace with:

```json
    "test:watch": "vitest",
    "test:e2e": "playwright test"
```

Don't miss the new comma after `"vitest"`.

Then add this at the end of `.gitignore`:

```txt
# playwright
test-results/
```

Playwright saves screenshots of failed tests there. We don't want them in Git.

---

## Step 2: Make a small video

Run these in the project folder:

```txt
mkdir -p e2e
ffmpeg -f lavfi -i color=c=navy:s=320x180:r=5:d=200 -pix_fmt yuv420p -c:v libx264 -g 5 e2e/test-video.mp4
```

This makes a plain blue video. It is 200 seconds long (`d=200`), but only about 40 KB.

**Check:** `e2e/test-video.mp4` exists and you can open it.

---

## Step 3: Add the settings

Create `playwright.config.js` in the project folder:

```js
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  reporter: "list",
  use: {
    baseURL: "http://localhost:5199",
    channel: "chrome", // use the Chrome already on this computer
    viewport: { width: 1280, height: 800 },
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "bunx vite --port 5199 --strictPort",
    url: "http://localhost:5199/watch/",
    reuseExistingServer: false,
  },
});
```

- `testDir`: where the tests are.
- `baseURL`: lets us write `/watch/` instead of the full address.
- `channel: "chrome"`: use your own Chrome, so there is nothing else to download.
- `webServer`: starts the site before the tests and stops it afterwards. You **don't** need to run `bun run dev`.
- Port `5199` is just a number that is probably free. `--strictPort` gives an error if it isn't, so we never test the wrong site.

---

## Step 4: Make the fakes

Create `e2e/fakes.js`. Paste both pieces, in order.

### 4a. The fake data

```js
// 60 lines, 3 seconds each, with no silence between them
const cues = Array.from({ length: 60 }, (_, i) => ({
  start: i * 3,
  end: i * 3 + 3,
  text: `This is line number ${i + 1} of the test transcript.`,
}));

const videos = [
  { slug: "with-text", title: "Video with text" },
  { slug: "no-text", title: "Video without text" },
].map((video) => ({ ...video, fileUrl: "/e2e/test-video.mp4", clips: [] }));

const js = (body) => ({ contentType: "text/javascript", body });
```

`Array.from({ length: 60 }, ...)` makes a list of 60 items. Line 1 is 0–3 seconds, line 2 is 3–6 seconds, and so on. There is no silence, so there is always a current line.

### 4b. The fake login and API

```js
export async function setupFakes(page) {
  // a fake user who is always logged in
  await page.route("**/firebase.js", (route) =>
    route.fulfill(
      js(`export const auth = {
        currentUser: { uid: "test-user", getIdToken: async () => "fake" },
      };`),
    ),
  );

  await page.route("**/firebase-auth.js", (route) =>
    route.fulfill(
      js(`export const onAuthStateChanged = (auth, run) =>
        setTimeout(() => run(auth.currentUser));
      export const signOut = () => {};`),
    ),
  );

  // fake API answers
  await page.route("**/api/playlists/*", (route) =>
    route.fulfill({ json: { title: "Test playlist", videos } }),
  );

  await page.route("**/api/videos/*/cues", (route) =>
    route.fulfill({ json: route.request().url().includes("with-text") ? cues : [] }),
  );
}
```

`page.route(address, ...)` means: "when the page asks for this address, stop, and I will answer". `route.fulfill(...)` is our answer.

In an address, `*` means "anything here", and `**` means "anything, including slashes".

---

## Step 5: Write the first test

Create `e2e/focus.spec.js`.

### 5a. Helpers

These are small functions that we use in many tests:

```js
import { test, expect } from "@playwright/test";
import { setupFakes } from "./fakes.js";

// ---------- helpers ----------

async function openVideo(page, slug = "with-text") {
  await setupFakes(page);
  await page.goto(`/watch/?playlist=test&slug=${slug}`);
  await expect(page.locator("#transcript")).toBeVisible(); // the video is ready
}

// start the video at this second
const playFrom = (page, time) =>
  page.locator("video").evaluate((video, time) => {
    video.muted = true;
    video.currentTime = time;
    return video.play();
  }, time);

const isPaused = (page) => page.locator("video").evaluate((v) => v.paused);
const currentTime = (page) => page.locator("video").evaluate((v) => v.currentTime);

const scrollTranscript = (page, top) =>
  page.locator("#transcript").evaluate((box, top) => {
    box.scrollTop = top;
  }, top);

// the text of the first line the reader can see
const topLine = (page) =>
  page.locator("#transcript").evaluate((box) => {
    const boxTop = box.getBoundingClientRect().top;
    const row = [...box.children].find(
      (p) => p.getBoundingClientRect().bottom > boxTop + 1,
    );
    return row.textContent;
  });

const focusButton = (page) => page.locator("#focus-toggle");
const body = (page) => page.locator("body");
const firstWord = (page) => page.locator("#transcript .word").first();
```

- `page` is the browser tab.
- `page.locator("...")` finds an element with a CSS selector, like `$("...")` in jQuery.
- `.evaluate(...)` runs a function **inside the page**. We need it for things like `video.currentTime`.
- `await` means "wait until this is finished". Almost everything in Playwright needs it.

### 5b. One test

Paste this below the helpers:

```js
// ---------- tests ----------

test("the video keeps playing in focus mode", async ({ page }) => {
  await openVideo(page);
  await playFrom(page, 10);
  await focusButton(page).click();

  await expect(body(page)).toHaveClass(/focus-mode/);
  const before = await currentTime(page);
  await expect.poll(() => currentTime(page)).toBeGreaterThan(before + 0.5);
  expect(await isPaused(page)).toBe(false);
});
```

Most tests have three parts:

1. **Prepare:** open the video and play it.
2. **Do:** click the button.
3. **Check:** `expect(...)` says what should be true. If it isn't, the test fails.

`expect.poll` checks again and again for up to 5 seconds. We use it because the video needs a moment to move forward.

**Check:** run it.

```txt
bun run test:e2e
```

You should see `1 passed`. You won't see a browser window, because Playwright hides it. To watch it work, run:

```txt
bun run test:e2e --headed
```

---

## Step 6: Add the other tests

Paste these at the end of `e2e/focus.spec.js`:

```js
test("the video stays in place when the transcript scrolls", async ({ page }) => {
  await openVideo(page);
  await focusButton(page).click();

  const before = await page.locator("video").boundingBox();
  await page.locator("#transcript").hover();
  await page.mouse.wheel(0, 1000);

  await expect
    .poll(() => page.locator("#transcript").evaluate((box) => box.scrollTop))
    .toBeGreaterThan(500);
  expect(await page.locator("video").boundingBox()).toEqual(before);
});

test("'Show current line' takes the reader back", async ({ page }) => {
  await openVideo(page);
  await focusButton(page).click();
  await playFrom(page, 10);
  await expect(page.locator("#transcript p.active")).toBeInViewport();

  await scrollTranscript(page, 1500);
  await page.locator("#jump-to-line").click();
  await expect(page.locator("#transcript p.active")).toBeInViewport();
});

test("text size changes and keeps the reader's place", async ({ page }) => {
  await openVideo(page);
  await focusButton(page).click();
  await scrollTranscript(page, 1000);
  const line = await topLine(page);

  await page.locator("#text-larger").click();
  await expect(page.locator("#transcript p").first()).toHaveCSS("font-size", "22px");
  expect(await topLine(page)).toBe(line);

  await page.locator("#text-smaller").click();
  await expect(page.locator("#transcript p").first()).toHaveCSS("font-size", "20px");
  expect(await topLine(page)).toBe(line);
});

test("turning focus mode on and off keeps the reader's place", async ({ page }) => {
  await openVideo(page);
  await scrollTranscript(page, 600);
  const line = await topLine(page);

  await focusButton(page).click();
  expect(await topLine(page)).toBe(line);

  await focusButton(page).click();
  expect(await topLine(page)).toBe(line);
});

test("Esc exits focus mode", async ({ page }) => {
  await openVideo(page);
  await focusButton(page).click();
  await expect(body(page)).toHaveClass(/focus-mode/);

  await page.keyboard.press("Escape");
  await expect(body(page)).not.toHaveClass(/focus-mode/);
  await expect(focusButton(page)).toHaveText("Focus on transcript");
});

test("blur and 'Show transcript' come back after focus mode", async ({ page }) => {
  await openVideo(page);
  await page.locator("#blur-mode").selectOption("all");
  await page.locator("#show-transcript").uncheck();
  await expect(page.locator("#transcript")).toBeHidden();

  await focusButton(page).click();
  await expect(page.locator("#transcript")).toBeVisible();
  await expect(firstWord(page)).toHaveCSS("filter", "none");

  await focusButton(page).click();
  await expect(page.locator("#transcript")).toBeHidden();
  await expect(page.locator("#show-transcript")).not.toBeChecked();
  await expect(page.locator("#blur-mode")).toHaveValue("all");
  await expect(firstWord(page)).toHaveCSS("filter", "blur(6px)");
});

test("clicking a word pauses the video and logs the word", async ({ page }) => {
  const messages = [];
  page.on("console", (message) => messages.push(message.text()));

  await openVideo(page);
  await focusButton(page).click();
  await playFrom(page, 1);
  await firstWord(page).click();

  await expect.poll(() => messages).toContain("Look up: This");
  expect(await isPaused(page)).toBe(true);
});

test("clicking a time jumps there", async ({ page }) => {
  await openVideo(page);
  await focusButton(page).click();
  await page.locator("#transcript .time").nth(5).click(); // line 6 starts at 15 s

  await expect.poll(() => currentTime(page)).toBeGreaterThanOrEqual(15);
  expect(await currentTime(page)).toBeLessThan(20);
});

test("focus mode and text size are remembered", async ({ page }) => {
  await openVideo(page);
  await focusButton(page).click();
  await page.locator("#text-larger").click();
  await page.reload();

  await expect(body(page)).toHaveClass(/focus-mode/);
  await expect(page.locator("#transcript p").first()).toHaveCSS("font-size", "22px");
});

test("a video without a transcript shows a message", async ({ page }) => {
  await openVideo(page, "no-text");
  await focusButton(page).click();
  await expect(page.getByText("This video has no transcript yet.")).toBeVisible();
});

test("on a phone, the video is above the transcript", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openVideo(page);
  await focusButton(page).click();

  const video = await page.locator("video").boundingBox();
  const transcript = await page.locator("#transcript").boundingBox();
  expect(transcript.y).toBeGreaterThanOrEqual(video.y + video.height - 1);
  expect(transcript.height).toBeGreaterThan(200);
});
```

You can read most of them like English. A few notes:

- **Every test starts fresh**, with an empty `localStorage`. One test can't break another.
- `toHaveCSS` checks the style the browser really uses.
- `boundingBox()` gives the position and size of an element. If the video's box is the same before and after scrolling, the video didn't move.
- `page.on("console", ...)` collects the console messages, so we can look for `Look up: This`.

**Check:** run `bun run test:e2e`. You should see `12 passed`.

---

## Step 7: Break it on purpose

A test that can never fail is useless. Let's make sure yours can.

In `watch/watch.js`, inside `applyBlur`, change this line:

```js
  const blur = focusMode ? "none" : mode; // never blur in focus mode
```

to this:

```js
  const blur = mode;
```

Run `bun run test:e2e` again. Two tests should fail: the blur test and the "clicking a word" test. Read the message: it shows what the test expected and what it got. There is also a screenshot in `test-results/`.

**Now change the line back**, and run the tests again. All 12 should pass.

---

## Useful commands

| Command | What it does |
|---|---|
| `bun run test:e2e` | run all the tests |
| `bun run test:e2e --headed` | show the browser |
| `bun run test:e2e -g "Esc"` | run only tests with "Esc" in the name |
| `bun run test:e2e --ui` | open a window where you can see each step |

## If something goes wrong

| Problem | Look at |
|---|---|
| `localhost:5199 is already used` | Another program uses this port. Change `5199` in all three places in `playwright.config.js`. |
| `Chromium distribution 'chrome' is not found` | Google Chrome isn't installed. |
| Every test fails at `openVideo` | Check `fakes.js`, `e2e/test-video.mp4` and your internet connection (jQuery). |
| `Cannot find module './fakes.js'` | `fakes.js` must be in the `e2e` folder. |
| A test fails after you changed the page | Good, that is its job! Decide if the page is wrong, or if the test needs an update. |

## What these tests can't tell you

Please still check these yourself:

- Do your real login and real videos work?
- Is the text comfortable to read?
- How does it feel on a real phone?

When you build the word lookup, add a test for it here too.
