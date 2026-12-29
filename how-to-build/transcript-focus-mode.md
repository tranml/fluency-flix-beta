# How to build: transcript focus mode

You will add a **Focus on transcript** button to the watch page. It switches to a layout made for reading:

```
┌───────────────────────────────────────────┐
│ [Exit focus]   Video title        A−  A+  │
├────────────────────────────┬──────────────┤
│ 1:03  You wanna know the   │ small video  │
│       secret to surviving  ├──────────────┤
│       air travel?          │ repeat line  │
│ 1:07  After you get where  │ speed        │
│       you're going...      │              │
│  (this side scrolls)       │              │
└────────────────────────────┴──────────────┘
```

You will change two files:

- `watch/index.html` (steps 1 and 2)
- `watch/watch.js` (steps 3 and 4)

Looking up words stays as it is now: clicking a word pauses the video and logs the word to the console.

## The main idea

The button adds one class, `focus-mode`, to `<body>`. The CSS does the rest:

```css
.focus-mode .side { ... }  /* only applies while body has the class */
```

Remove the class and the normal layout comes back. The video element never moves in the HTML, so it keeps playing when you switch.

## Before you start

Commit your work, so you can always go back. Then run `bun run dev` and open a video that has a transcript, such as Die Hard.

In each step, use your editor's search (Ctrl+F) to find the "Find" code.

---

## Step 1: Change the HTML

File: `watch/index.html`

We use two helper classes:

- `focus-hide`: hide this in focus mode.
- `focus-keep`: keep this. In focus mode we hide everything in the settings area (`.rest`) **except** items with this class.

### 1a. Hide the page header

Find:

```html
    <p>
      <a href="/">← All playlists</a>
```

Replace with:

```html
    <p class="focus-hide">
      <a href="/">← All playlists</a>
```

### 1b. Hide the title and playlist

Find:

```html
      <h1 id="title"></h1>
      <div id="playlist"></div>
```

Replace with:

```html
      <h1 id="title" class="focus-hide"></h1>
      <div id="playlist" class="focus-hide"></div>
```

### 1c. Add the focus bar

Find:

```html
      <p id="watch-total"></p>
```

Replace with:

```html
      <p id="watch-total" class="focus-hide"></p>

      <div class="focus-bar">
        <button type="button" id="focus-toggle">Focus on transcript</button>
        <span id="focus-title"></span>
        <button type="button" id="text-smaller" aria-label="Smaller text">A−</button>
        <button type="button" id="text-larger" aria-label="Larger text">A+</button>
      </div>
```

`aria-label` tells screen readers what "A−" and "A+" mean.

### 1d. Hide the caption under the video

It repeats the transcript, so we don't need it in focus mode.

Find:

```html
          <p id="current-cue"></p>
```

Replace with:

```html
          <p id="current-cue" class="focus-hide"></p>
```

### 1e. Keep "Repeat this line" and the speed buttons

Find:

```html
          <label
            ><input type="checkbox" id="loop-cue" /> Repeat this line</label
          >
```

Replace with:

```html
          <label class="focus-keep"
            ><input type="checkbox" id="loop-cue" /> Repeat this line</label
          >
```

Then find:

```html
          <div class="speed">
```

Replace with:

```html
          <div class="speed focus-keep">
```

**Check:** reload the page. You see three new buttons above the video. They do nothing yet.

---

## Step 2: Add the CSS

File: `watch/index.html`

Paste all the CSS in this step, in order, at the **end** of the `<style>` block, just before `</style>`. The order matters: when two rules are equally strong, the later one wins.

### 2a. The bar, and what to hide

```css
      /* ---------- transcript focus ---------- */

      .focus-bar {
        display: flex;
        align-items: center;
        gap: 8px;
      }

      #focus-title,
      #text-smaller,
      #text-larger {
        display: none;
      }

      .focus-mode .focus-hide,
      .focus-mode .rest > :not(.focus-keep),
      .focus-mode #status:empty {
        display: none;
      }
```

- The title and text size buttons are hidden until focus mode is on.
- `>` means "direct child", and `:not(.focus-keep)` means "without this class". Together: hide every direct child of `.rest` that isn't marked `focus-keep`.
- `#status:empty` hides the message line only when it has no message. Errors still show. See [Learn more: `:empty`](#learn-more-empty) at the end.

### 2b. Fill the window

```css
      /* the page fills the window and doesn't scroll */
      body.focus-mode {
        display: flex;
        flex-direction: column;
        height: 100dvh;
        max-width: none;
        margin: 0;
        padding: 0;
        overflow: hidden;
        background: #f4f7ff;
        color: #101a30;
      }

      .focus-mode #lesson {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
      }

      .focus-mode #status,
      .focus-mode #resume {
        margin: 0;
        padding: 8px 16px;
      }
```

- `100dvh` is the full height of the window. It also adjusts when a phone's address bar appears or disappears.
- `flex: 1` means "take all the space that is left".
- `min-height: 0` is easy to forget. Without it, the long transcript would stretch the page instead of scrolling inside its box.

### 2c. Style the bar

```css
      .focus-mode .focus-bar {
        padding: 4px 16px;
        background: #fff;
        border-bottom: 1px solid #d7e1f2;
      }

      .focus-mode #focus-title {
        display: block;
        flex: 1;
        min-width: 0;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
        font-weight: 600;
      }

      .focus-mode #text-smaller,
      .focus-mode #text-larger {
        display: block;
      }

      .focus-mode button {
        min-width: 44px;
        min-height: 44px;
      }

      .focus-mode button:focus-visible {
        outline: 3px solid #086bff;
        outline-offset: 2px;
      }
```

A long title is cut off with "…". The buttons are at least 44px, which is easy to tap.

### 2d. Transcript left, video right

```css
      /* transcript on the left, video and controls on the right */
      .focus-mode .columns {
        flex: 1;
        min-height: 0;
        grid-template-columns: minmax(0, 1fr) 340px;
        grid-template-rows: auto minmax(0, 1fr);
        column-gap: 0;
      }

      .focus-mode .side {
        grid-column: 1;
        grid-row: 1 / 3;
        background: #fff;
      }

      .focus-mode .player {
        grid-column: 2;
        grid-row: 1;
        padding: 16px 16px 0;
      }

      .focus-mode .rest {
        grid-column: 2;
        grid-row: 2;
        padding: 8px 16px;
        overflow-y: auto;
      }
```

The grid has two columns and two rows:

| | Column 1 (wide) | Column 2 (340px) |
|---|---|---|
| Row 1 | transcript | video |
| Row 2 | transcript | settings |

`grid-row: 1 / 3` means "from line 1 to line 3", so the transcript covers both rows. See [Learn more: grid lines](#learn-more-grid-lines) at the end. `#transcript` already has `overflow-y: auto`, so it gets its own scroll.

### 2e. Make the text nice to read

```css
      /* comfortable reading text */
      .focus-mode #transcript p {
        position: relative;
        max-width: 720px;
        box-sizing: border-box;
        margin: 0 auto;
        padding: 8px 16px 8px 80px;
        font-size: var(--focus-size, 20px);
        line-height: 1.6;
      }

      .focus-mode #transcript p.active {
        background: #eaf0fc;
        color: #101a30;
        box-shadow: inset 4px 0 #086bff;
      }

      .focus-mode .time {
        position: absolute;
        left: 16px;
        top: 12px;
        margin: 0;
        font-size: 14px;
        color: #0052cc;
      }
```

- `max-width: 720px` keeps lines short, which is easier to read.
- The 80px of left padding makes room for the time, which sits there with `position: absolute`.
- `var(--focus-size, 20px)` is a CSS variable. It uses 20px until our JavaScript sets another size.

### 2f. Phones

```css
      /* phones: video, then transcript, then controls */
      @media (max-width: 800px) {
        .focus-mode .columns {
          grid-template-columns: minmax(0, 1fr);
          grid-template-rows: auto minmax(0, 1fr) auto;
        }

        .focus-mode .player {
          grid-column: 1;
          grid-row: 1;
          padding: 0;
        }

        .focus-mode video {
          max-height: 30dvh;
        }

        .focus-mode .side {
          grid-column: 1;
          grid-row: 2;
        }

        .focus-mode #transcript {
          position: absolute;
          height: auto;
        }

        .focus-mode .rest {
          grid-column: 1;
          grid-row: 3;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          padding: 4px 16px;
          border-top: 1px solid #d7e1f2;
        }

        .focus-mode .speed {
          margin: 0;
          padding: 0 8px;
        }
      }
```

On small screens there is one column: video, then transcript, then settings.

**Check:** reload the page. Only the **Focus on transcript** button shows now. To preview the layout, open the browser console and run:

```js
$("body").addClass("focus-mode")
```

The new layout appears. The words may still be blurred, and the button doesn't work yet. Reload to go back.

---

## Step 3: Change the existing JavaScript

File: `watch/watch.js`

### 3a. Remember if focus mode is on

Find, near the top:

```js
const $blurMode = $("#blur-mode");
```

Replace with:

```js
const $blurMode = $("#blur-mode");

let focusMode = read("focusMode") === "yes"; // is transcript focus on?
```

`read()` is your own helper, further down in the file. It gets a value from `localStorage`. We can use it before its place in the file because JavaScript loads `function name() {}` functions first.

### 3b. Show a message when there is no transcript

Find, inside `loadTranscript`:

```js
  $("#transcript").empty().append(rows);
```

Replace with:

```js
  $("#transcript").empty().append(rows);

  if (!cues.length) {
    $("#transcript").append($("<p>", { text: "This video has no transcript yet." }));
  }
```

Without this, a video with no transcript would show a big empty box. See [Learn more: `!cues.length`](#learn-more-cueslength) at the end.

### 3c. Show the video title in the bar

Find, inside `selectVideo`:

```js
  currentItem = item;
```

Replace with:

```js
  currentItem = item;
  $("#focus-title").text(item.title ?? item.slug);
```

`??` means "if there is no title, use the slug".

### 3d. Never blur in focus mode

Find, inside `applyBlur`:

```js
  const mode = $blurMode.val();

  $("#lesson")
    .toggleClass("blurred", mode !== "none") // options 2 and 3
    .toggleClass("show-current", mode === "current"); // option 3 only
```

Replace with:

```js
  const mode = $blurMode.val();
  const blur = focusMode ? "none" : mode; // never blur in focus mode

  $("#lesson")
    .toggleClass("blurred", blur !== "none") // options 2 and 3
    .toggleClass("show-current", blur === "current"); // option 3 only
```

Leave the rest of the function alone. It still saves `mode`, the user's own choice, so the blur returns when they exit.

### 3e. Always show the transcript in focus mode

Find the whole `applyTranscript` function and replace it with:

```js
function applyTranscript() {
  const checked = $showTranscript.prop("checked");
  const show = focusMode || checked; // always show it in focus mode

  $(".side").prop("hidden", !show);
  $(".columns").toggleClass("no-transcript", !show);

  try {
    localStorage.setItem("showTranscript", checked ? "yes" : "no");
  } catch {}
}
```

`checked` is what the user chose, and `show` is what we do now. We save only `checked`, so focus mode never changes their setting.

### 3f. Move the scrolling code

The old `applyTranscript` also scrolled to the current line. Now that should happen only when the user clicks the checkbox.

Find:

```js
$showTranscript.on("change", applyTranscript);
applyTranscript();
```

Replace with:

```js
$showTranscript.on("change", () => {
  applyTranscript();

  // it couldn't scroll while hidden, so catch up now
  if (video.currentTime > 0) scrollToLine(video.currentTime);
});
applyTranscript();
```

**Check:** reload the page. Everything works as before, including the "Subtitles" menu and the "Show transcript" checkbox. The new button still does nothing.

---

## Step 4: Add the focus mode code

File: `watch/watch.js`

Paste all the code in this step, in order, right **after** the last `applyTranscript();` from step 3f and **before** `async function loadPlaylist()`.

### 4a. Keep the reader's place

```js
// ---------- transcript focus ----------

// make a change to the layout without losing the reader's place
function keepPlace(change) {
  const $box = $("#transcript");

  // the first line they can see now
  const row =
    $box.is(":visible") &&
    $box
      .children()
      .toArray()
      .find((p) => $(p).offset().top + $(p).outerHeight() > $box.offset().top + 1);

  change();

  if (row) {
    // put the same line back at the top
    $box.stop();
    $box.scrollTop($box.scrollTop() + $(row).offset().top - $box.offset().top);
  } else if (video.currentTime > 0) {
    scrollToLine(video.currentTime);
  }

  updateJumpButton();
}
```

When the text gets bigger or the box gets wider, the lines move, and the reader would lose their place. So this function:

1. finds the first line they can see,
2. makes the change,
3. scrolls that same line back to the top.

`change` is a function that we pass in. `change()` runs it.

See [Learn more: the reader's place](#learn-more-the-readers-place) at the end.

### 4b. Turn focus mode on and off

```js
function applyFocus() {
  $("body").toggleClass("focus-mode", focusMode);
  $("#focus-toggle").text(focusMode ? "Exit focus" : "Focus on transcript");

  applyBlur();
  applyTranscript();

  write("focusMode", focusMode ? "yes" : "no");
}

function toggleFocus() {
  keepPlace(() => {
    focusMode = !focusMode;
    applyFocus();
  });
}

$("#focus-toggle").on("click", toggleFocus);

$(document).on("keydown", (event) => {
  // in fullscreen, Esc should only close fullscreen
  if (event.key === "Escape" && focusMode && !document.fullscreenElement) {
    toggleFocus();
  }
});
```

`!focusMode` flips the value: `true` becomes `false`, and `false` becomes `true`. `write()` is your helper that saves to `localStorage`.

### 4c. Change the text size

```js
const MIN_TEXT = 16;
const MAX_TEXT = 32;
let textSize = Number(read("focusTextSize")) || 20;

function setTextSize(size) {
  textSize = Math.min(MAX_TEXT, Math.max(MIN_TEXT, size)); // stay in range

  keepPlace(() => $("body").css("--focus-size", `${textSize}px`));

  $("#text-smaller").prop("disabled", textSize <= MIN_TEXT);
  $("#text-larger").prop("disabled", textSize >= MAX_TEXT);
  write("focusTextSize", textSize);
}

$("#text-smaller").on("click", () => setTextSize(textSize - 2));
$("#text-larger").on("click", () => setTextSize(textSize + 2));
```

This works like your `setSpeed` function. `Math.min` and `Math.max` keep the size between 16 and 32. Then we put it in the `--focus-size` variable that the CSS uses.

### 4d. Start

```js
applyFocus();
setTextSize(textSize);
```

These lines run once when the page loads, to restore the saved settings.

---

## Step 5: Test it

- [ ] Play the video and click **Focus on transcript**. The video keeps playing.
- [ ] Scroll the transcript. The video stays in place.
- [ ] Scroll away from the current line. **Show current line** appears and takes you back. (It doesn't show during silence, when no line is being spoken. That is normal.)
- [ ] Click **A+** and **A−**. The size changes and you keep your place.
- [ ] Press Esc. The normal layout comes back.
- [ ] Choose "Blur all lines" and turn off "Show transcript". Focus mode still shows clear text. After you exit, both settings are as you left them.
- [ ] Click a word. The video pauses and the console shows `Look up: ...`.
- [ ] Click a time. The video jumps there.
- [ ] Reload in focus mode. You are still in focus mode, with the same text size.
- [ ] Open a video with no transcript. You see the message.
- [ ] Make the window narrow, like a phone. The video is on top and the transcript is below.

## If something goes wrong

| Problem | Look at |
|---|---|
| The page stays on "Loading..." | Open the console (F12) and read the red error. It is often a missing `}` or `)`. |
| `focusMode is not defined` | Step 3a is missing. |
| `Identifier ... has already been declared` | You pasted the same code twice. |
| The button does nothing | Check step 4, and that the button's id is `focus-toggle`. |
| The whole page scrolls in focus mode | Check `min-height: 0` in steps 2b and 2d. |
| The layout looks wrong | The new CSS must be at the end of the `<style>` block, in order. |
| The words are still blurred | Check step 3d. |

To start again, undo your changes to the two files. This **deletes** any uncommitted work in them:

```txt
git restore watch/index.html watch/watch.js
```

## Next: looking up words

There is free space under the speed buttons for the meaning of a word. When you build that, start from this line in `watch.js`:

```js
console.log("Look up:", word);
```

---

## Learn more: `:empty`

[← Back to step 2a](#2a-the-bar-and-what-to-hide)

`:empty` matches an element that has **nothing inside it**: no text and no other elements.

```html
<p id="status"></p>              <!-- :empty matches -->
<p id="status">Loading...</p>    <!-- doesn't match: has text -->
<p id="status"> </p>             <!-- doesn't match: has a space -->
<p id="status"><span></span></p> <!-- doesn't match: has an element -->
```

The space is the common trap: even one space or line break means the element is not empty. An HTML comment is fine, though.

### In our page

```css
.focus-mode #status:empty {
  display: none;
}
```

This reads: "in focus mode, hide `#status` when it has nothing inside."

The JavaScript already changes that text:

```js
$("#status").text("Loading...");  // not empty, so it shows
$("#status").text("");            // empty, so it hides
```

The browser checks again each time the content changes, so you don't need `.show()` or `.hide()`. We need this rule because focus mode gives `#status` some padding, so an empty one would still leave a blank strip at the top.

### Real-life examples

**1. Form errors:** the red box only appears when there is a message.

```css
.error {
  padding: 8px;
  background: #fee2e2;
  color: #991b1b;
}

.error:empty {
  display: none;
}
```

```js
$(".error").text("Please enter your email."); // box appears
$(".error").text("");                         // box disappears
```

**2. Notification badge:** no red dot when there is no number.

```css
.badge:empty {
  display: none;
}
```

```html
Messages <span class="badge">3</span>
Messages <span class="badge"></span>  <!-- hidden -->
```

`0` is text, so a badge with `0` still shows.

**3. Empty list message:** show something instead of hiding it.

```css
#saved-words:empty::before {
  content: "No saved words yet.";
  color: #666;
}
```

```html
<div id="saved-words"></div>
```

When you add the first word, the message disappears by itself. For important messages, use real HTML text instead, because some screen readers may skip text made with CSS.

### Try it

Open the console on the watch page and run these one at a time:

```js
$("#status").text("Hello!")
$("#status").is(":empty")   // false
$("#status").text("")
$("#status").is(":empty")   // true
```

[← Back to step 2a](#2a-the-bar-and-what-to-hide)

---

## Learn more: grid lines

[← Back to step 2d](#2d-transcript-left-video-right)

The "lines" in `grid-row: 1 / 3` are the **edges** of the rows, not the rows themselves. Think of a fence: 2 panels need 3 posts. In the same way, 2 rows have 3 lines.

```
line 1 ─────────────┬──────────────
        transcript  │ video          ← row 1
line 2              ├──────────────
        transcript  │ settings       ← row 2
line 3 ─────────────┴──────────────
```

So `grid-row: 1 / 3` means "start at the top edge (line 1) and stop at the bottom edge (line 3)". That covers row 1 and row 2.

The common mistake is to read it as "rows 1 to 3". There is no row 3 here; `3` is where the box **stops**.

| Code | Covers |
|---|---|
| `grid-row: 1 / 2` | row 1 only |
| `grid-row: 2 / 3` | row 2 only |
| `grid-row: 1 / 3` | rows 1 and 2 |
| `grid-row: 1` | row 1 only (short for "start at line 1, take one row") |

That is why the video uses `grid-row: 1` and the settings use `grid-row: 2`, while the transcript needs `1 / 3` to sit beside both of them.

You can also write it this way, which some people find easier to read:

```css
grid-row: 1 / span 2;  /* start at line 1, cover 2 rows */
```

Columns work the same way: `grid-column: 1 / 3` would cover both columns.

### See it yourself

1. Finish step 2, then run `$("body").addClass("focus-mode")` in the console.
2. Open the **Elements** tab in Chrome DevTools.
3. Click the small **grid** badge next to `<div class="columns">`.

Chrome draws the grid on the page with the line numbers.

[← Back to step 2d](#2d-transcript-left-video-right)

---

## Learn more: `!cues.length`

[← Back to step 3b](#3b-show-a-message-when-there-is-no-transcript)

`if (!cues.length)` means **"if there are no cues"**, so the video has no transcript lines.

`cues` is the array of transcript lines from the API:

```js
[
  { start: 58.9, end: 61.8, text: "What gives you that idea?" },
  { start: 63.2, end: 67.7, text: "You wanna know the secret..." }
]
```

Read the condition in three parts:

1. `cues.length` is the number of items in the array, so `2` here. For an empty array `[]`, it's `0`.
2. An `if` needs true or false, so JavaScript converts the number: `0` counts as **false**, and any other number counts as **true**.
3. `!` means "not", so it flips the result.

| `cues` | `cues.length` | `!cues.length` | Message shows? |
|---|---|---|---|
| 2 lines | `2` | `false` | No |
| `[]` | `0` | `true` | Yes |

It does the same as this longer version, which you can use if you find it clearer:

```js
if (cues.length === 0) {
```

### Why not just `if (!cues)`?

Because an empty array still counts as true in JavaScript. `![]` is `false`, so the message would never show. You have to check the length.

It works here because the server always sends an array. When a video has no transcript file, `findTranscript` in `src/transcripts.ts` returns `[]`. If `cues` were `undefined`, `cues.length` would throw an error.

### The same idea in our code

This is in `watch.js`, in the code that handles clicks on a line:

```js
if (!$line.find(".word").length) return; // nothing to reveal
```

It means "if this line has no words, stop here". It's very common in jQuery, because `$(...)` also always counts as true, even when it finds nothing.

### Try it

Run these in the console, one at a time:

```js
![].length        // true
!["hello"].length // false
![]               // false (the trap)
```

[← Back to step 3b](#3b-show-a-message-when-there-is-no-transcript)

---

## Learn more: the reader's place

[← Back to step 4a](#4a-keep-the-readers-place)

The "reader's place" is **the line they are reading now**, like a finger on a page of a book. "Keep it" means that after the layout changes, that same line is still at the top of the box.

### The problem

The browser doesn't remember which *line* you are reading. It only remembers how many *pixels* you have scrolled, for example `scrollTop = 1000`.

When you click **A+**, every line gets taller, but the scroll stays at 1000 pixels:

```
Before A+                       After A+, without keepPlace
┌──────────────────────────┐    ┌──────────────────────────┐
│ Line 21  ← reading this  │    │ Line 17  ← what's this?  │
│ Line 22                  │    │ Line 18                  │
│ Line 23                  │    │ Line 19                  │
└──────────────────────────┘    └──────────────────────────┘
  scrollTop = 1000                scrollTop = 1000
```

If each line grows from 50px to 60px, 1000 pixels now covers only about 16 lines instead of 20. Line 21 has moved down out of view, and the reader has to search for it.

The same thing happens when you turn focus mode on or off, because the box width and text size change.

### The solution

`keepPlace` remembers the line instead of the pixels:

1. **Before:** "The first line they can see is line 21."
2. **Change:** make the text bigger.
3. **After:** "Where is line 21 now? Scroll there."

In this example, it changes the scroll from 1000 to 1200, so line 21 is back at the top.

This is the line that does step 3:

```js
$box.scrollTop($box.scrollTop() + $(row).offset().top - $box.offset().top);
```

It means: **new scroll = current scroll + how far the line is from the top of the box**. Here, line 21 is 200px below the top, so 1000 + 200 = 1200.

### See it yourself

After step 4, scroll to the middle of the transcript and click **Focus on transcript**, then **Exit focus**. The top line stays the same.

Then temporarily remove `keepPlace` from `toggleFocus`:

```js
function toggleFocus() {
  focusMode = !focusMode;
  applyFocus();
}
```

Reload, scroll to the middle and click the button again. Now a different line is at the top. Remember to put the `keepPlace` code back afterwards.

**Why not test it with A+?** Some browsers, such as Chrome, can keep your place by themselves when only the text size changes. This is called "scroll anchoring". It doesn't help when the whole layout changes, and not every browser has it, so we use `keepPlace` for both.

[← Back to step 4a](#4a-keep-the-readers-place)
