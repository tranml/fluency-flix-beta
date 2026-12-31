import { auth } from "/firebase.js";
import { turnOffPush } from "/chat/push-client.js";
import { startSmallChat } from "/chat/small-chat.js";
import {
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";

const $video = $("#video-player");
const video = $video[0];
const $endAction = $("#end-action");

const $blurMode = $("#blur-mode");

let focusMode = read("focusMode") === "yes"; // is transcript focus on?

// /watch/?playlist=unit-34&slug=34-br-pr-blends-1
const params = new URLSearchParams(location.search);
const playlist = params.get("playlist");
const slug = params.get("slug");
let startAt = Number(params.get("t")) || null; // a link to a moment in the video, in seconds

let videos = [];
let currentItem = null;
let selection = 0; // ignores slow requests for a video the user already left
const localFiles = new Map(); // slug → URL of a file from this device

const videoErrors = {
  1: "Loading was cancelled.",
  2: "A network problem interrupted the video.",
  3: "The video file is damaged or can't be decoded.",
  4: "The video wasn't found, or this format isn't supported.",
};

async function api(path) {
  const token = await auth.currentUser.getIdToken();
  return $.ajax({ url: path, headers: { Authorization: `Bearer ${token}` } });
}

const play = () => video.play()?.catch((error) => console.warn(error.message));

// put the line spoken at this time at the top of the transcript
function scrollToLine(time) {
  const $box = $("#transcript");
  const row = $box
    .children()
    .toArray()
    .find((p) => Number(p.dataset.end) > time + 0.1);

  if (row) {
    const top = $box.scrollTop() + $(row).offset().top - $box.offset().top;
    $box.stop().animate({ scrollTop: top }, 300);
  }
}

function isInView($row) {
  const $box = $("#transcript");

  const boxTop = $box.offset().top; // distance from the top of the page
  const boxBottom = boxTop + $box.outerHeight();

  const rowTop = $row.offset().top;
  const rowBottom = rowTop + $row.outerHeight();

  // the 1px allows for rounding
  return rowTop >= boxTop - 1 && rowBottom <= boxBottom + 1;
}

function updateJumpButton() {
  const $row = $("#transcript p.active"); // the line being spoken
  const show = $row.length > 0 && !isInView($row);
  $("#jump-to-line").prop("hidden", !show);
}

// "https://media.speakfc.com/abc/My.Video.mp4" → "My.Video.mp4"
const fileName = (item) =>
  item.fileUrl
    ? decodeURIComponent(
      new URL(item.fileUrl, location.href).pathname.split("/").pop(),
    )
    : `${item.slug}.mp4`; // for videos without a fileUrl

// ---------- clips ----------

function playClip(clip, $bar) {
  $video.off(".range");
  $("#clips progress").val(0);

  savePosition(); // keep their place before jumping
  practiceClip = clip;

  video.currentTime = clip.start;
  play();

  scrollToLine(clip.start);

  $video.on("timeupdate.range", () => {
    const percent =
      ((video.currentTime - clip.start) / (clip.end - clip.start)) * 100;
    $bar.val(Math.max(0, Math.min(100, percent)));

    if (video.currentTime >= clip.end) {
      if ($("#loop-clip").prop("checked")) {
        video.currentTime = clip.start;
      } else {
        video.pause();
        $video.off(".range");
      }
    }
  });
}

function showClips(clips) {
  $("#clips")
    .empty()
    .append(
      clips.map((clip) => {
        const $bar = $("<progress>", { max: 100, value: 0 });
        const $button = $("<button>", { type: "button", text: clip.title }).on(
          "click",
          () => playClip(clip, $bar),
        );
        return $("<div>", { class: "clip" }).append($button, $bar);
      }),
    );
}

// ---------- transcript ----------

const wordSpans = (text) =>
  text
    .split(/\s+/)
    .flatMap((word) => [$("<span>", { class: "word", text: word }), " "]);

async function loadTranscript(item, request) {
  const cues = await api(`/api/videos/${encodeURIComponent(item.slug)}/cues`);
  if (request !== selection) return;

  const rows = cues.map((cue) => {
    const time = new Date(cue.start * 1000).toISOString().slice(14, 19);
    const $time = $("<span>", { class: "time", text: time }).on("click", () => {
      $video.off(".range");
      video.currentTime = cue.start;
      play();
    });
    const words = wordSpans(cue.text);
    return $("<p>", { "data-end": cue.end }).append($time, words);
  });

  $("#transcript").empty().append(rows);

  if (!cues.length) {
    $("#transcript").append($("<p>", { text: "This video has no transcript yet." }));
  }

  if (video.currentTime > 0) scrollToLine(video.currentTime);

  let shown = -1;

  $video.off(".cues").on("timeupdate.cues", () => {
    const t = video.currentTime;
    const index = cues.findIndex((cue) => t >= cue.start && t < cue.end);
    if (index === shown) return; // same line, nothing to change
    shown = index;
    $("#current-cue").removeClass("revealed");

    rows.forEach(($row, i) => $row.toggleClass("active", i === index));
    updateJumpButton();

    $("#current-cue")
      .empty()
      .append(index < 0 ? "" : wordSpans(cues[index].text));
  });

  let repeating = null; // the line being repeated

  // the user jumped somewhere else: forget the old line
  $video.on("seeking.cues", () => {
    repeating = null;
  });

  $video.on("timeupdate.cues", () => {
    const t = video.currentTime;

    if ($("#loop-cue").prop("checked") && repeating && t >= repeating.end) {
      video.currentTime = repeating.start; // play it again
      return;
    }

    // the latest line that has started and not yet ended
    repeating =
      cues.findLast((cue) => t >= cue.start - 0.05 && t < cue.end) ?? repeating;
  });
}

$("#transcript").on("scroll", updateJumpButton);
$("#jump-to-line").on("click", () => scrollToLine(video.currentTime));

// ---------- videos ----------

async function selectVideo(item) {
  savePosition(); // the video they are leaving
  hideResume();
  practiceClip = null;
  checkResume = true;

  const request = ++selection;

  currentItem = item;
  $("#focus-title").text(item.title ?? item.slug);
  smallChat.pageChanged();

  $video.off(".range .cues .resume");
  video.pause();
  $video.removeAttr("src");
  video.load();
  $("#transcript").empty();
  $("#current-cue").empty();
  $("#status").text("Loading...");
  $("#source-note").text("");

  $("#playlist button").prop("disabled", false);
  $(`#playlist button[data-slug="${item.slug}"]`).prop("disabled", true);
  history.replaceState(
    null,
    "",
    `?${new URLSearchParams({ playlist, slug: item.slug })}`,
  );

  showClips(item.clips);
  loadTranscript(item, request).catch((error) => console.error(error));

  try {
    // a file from the device comes first, then the public URL, then a signed R2 link
    let url =
      localFiles.get(item.slug) ??
      item.fileUrl ??
      (await api(`/api/videos/${encodeURIComponent(item.slug)}/play`)).url;
    if (request !== selection) return false;

    url = localFiles.get(item.slug) ?? url; // a file may have been picked meanwhile
    if (video.getAttribute("src") !== url) video.src = url;

    if (localFiles.has(item.slug))
      $("#source-note").text("Playing from your device.");
    $("#status").text("");
    return true;
  } catch (error) {
    if (request === selection) {
      $("#status").text(
        `Could not load the video. You can load ${item.slug}.mp4 from your device.`,
      );
      $("#playlist button").prop("disabled", false);
    }
    console.error(error);
    return false;
  }
}

// swap the source of the current video, keeping the position, clip and transcript
function useLocalSource(url) {
  const time = video.currentTime;
  const wasPlaying = !video.paused;

  $video.off(".resume");
  video.src = url;
  $video.one("loadedmetadata.resume", () => {
    if (time > 0) video.currentTime = time;
    if (wasPlaying) play();
  });

  $("#status").text("");
  $("#source-note").text("Playing from your device.");
}

$("#local-file").on("change", async function () {
  const file = this.files[0];
  this.value = ""; // so the same file can be picked again
  if (!file) return;

  // "My.Video (1).mp4" → "My.Video.mp4"
  const name = file.name.replace(/ \(\d+\)(?=\.[^.]+$)/, "");

  // check the current video first, then the rest of the playlist
  const item = [currentItem, ...videos].find((v) => fileName(v) === name);

  if (!item) {
    $("#source-note").text(
      `"${file.name}" doesn't match a video in this playlist. For this video, pick ${currentItem.slug}.mp4`,
    );
    return;
  }

  const old = localFiles.get(item.slug);
  const url = URL.createObjectURL(file); // stays on the device, nothing is uploaded
  localFiles.set(item.slug, url);

  if (item === currentItem) useLocalSource(url);
  else await selectVideo(item);

  if (old) URL.revokeObjectURL(old);
});

// loadedmetadata: the browser has read the video's length and size
$video.on("loadedmetadata", () => {
  $("#transcript, #current-cue").prop("hidden", false);
});

// emptied: the video's source was cleared or changed
$video.on("emptied", () => {
  $("#transcript, #current-cue").prop("hidden", true);
  $("#jump-to-line").prop("hidden", true);
});

$video.on("error", () => {
  const error = video.error;
  if (!error || !currentItem) return;

  console.error("Video error", error.code, error.message, video.currentSrc);
  const reason = videoErrors[error.code] ?? "This video can't be played.";

  if (localFiles.get(currentItem.slug) === video.getAttribute("src")) {
    localFiles.delete(currentItem.slug);
    $("#source-note").text("");
    $("#status").text(`That file can't be played. ${reason}`);
  } else {
    $("#status").text(
      `${reason} You can load ${currentItem.slug}.mp4 from your device.`,
    );
  }
});

$video.on("ended", async () => {
  const action = $endAction.val();

  if (action === "repeat") {
    video.currentTime = 0;
    play();
  } else if (action === "next") {
    const next = videos[videos.indexOf(currentItem) + 1];
    if (next && (await selectVideo(next))) {
      checkResume = false; // autoplay: start from the beginning
      play();
    }
  }
});

// ---------- resume ----------

let practiceClip = null; // clip being practiced: don't save its position
let resumeAt = null; // saved time we're offering
let checkResume = false; // offer once each time a video is selected
let lastSaved = 0;

const userKey = (name) => `${name}:${auth.currentUser?.uid}`;
const positionKey = () => `${userKey("resume")}:${currentItem.slug}`;
const lastVideoKey = () => `${userKey("last")}:${playlist}`;

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { }
}

function savePosition() {
  // nothing loaded, or still waiting for the student's choice
  if (
    !auth.currentUser ||
    !currentItem ||
    !video.readyState ||
    resumeAt !== null
  )
    return;

  const t = video.currentTime;
  if (practiceClip) {
    if (t >= practiceClip.start - 0.5 && t <= practiceClip.end + 5) return;
    practiceClip = null; // they moved on to normal watching
  }

  const almostDone = t > video.duration - 15;
  write(positionKey(), almostDone ? null : t);
  lastSaved = Date.now();
}

function hideResume() {
  resumeAt = null;
  $("#resume").prop("hidden", true);
}

$video.on("timeupdate", () => {
  if (!video.paused && Date.now() - lastSaved > 5000) savePosition();
});
$video.on("pause", savePosition);
$video.on("ended", () => write(positionKey(), null));
window.addEventListener("pagehide", savePosition);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) savePosition();
});

$video.on("play", () => {
  hideResume(); // pressing play means "start from here"
  write(lastVideoKey(), currentItem.slug);
});

$video.on("loadedmetadata", () => {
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

  const saved = Number(read(positionKey()));
  if (saved < 10 || saved > video.duration - 15) return;

  if (video.currentTime > 1) return; // they already jumped somewhere

  resumeAt = saved;
  video.pause(); // wait for their choice, even if they pressed play early

  const minutes = Math.floor(saved / 60);
  const seconds = String(Math.floor(saved % 60)).padStart(2, "0");
  $("#resume-text").text(`Continue from ${minutes}:${seconds}?`);
  $("#resume").prop("hidden", false);
});

$("#resume-yes").on("click", () => {
  const time = resumeAt;
  hideResume();
  video.currentTime = time;
  play();
  scrollToLine(time);
});

$("#resume-no").on("click", () => {
  write(positionKey(), null);
  hideResume();
  video.currentTime = 0;
  play();
});

// ---------- watch time ----------

let startedAt = null; // when the timer started (null = not running)
let timedSlug = null; // the video being timed

let timedUid = null; // the student being timed

function startTimer() {
  if (startedAt !== null || !currentItem || !auth.currentUser) return;
  startedAt = performance.now();
  timedSlug = currentItem.slug;
  timedUid = auth.currentUser.uid; // still known if they log out
}

// save the time so far, and keep the timer running
function flushTimer() {
  if (startedAt === null) return;
  const now = performance.now();
  addWatchTime(timedSlug, (now - startedAt) / 1000);
  startedAt = now;
}

function stopTimer() {
  flushTimer();
  startedAt = null;
}

const watchKey = (uid) => `watch:${uid}`;
const today = () => new Date().toLocaleDateString("en-CA"); // "2026-12-25", local date

function loadWatchTime(uid) {
  try {
    const data = JSON.parse(localStorage.getItem(watchKey(uid)));
    if (Array.isArray(data)) return data;

    // old format: { date: { slug: seconds } }
    return Object.entries(data ?? {}).flatMap(([date, videos]) =>
      Object.entries(videos).map(([videoSlug, seconds]) => ({
        date,
        videoSlug,
        seconds,
      })),
    );
  } catch {
    return []; // blocked or damaged storage
  }
}

function addWatchTime(slug, seconds) {
  const rows = loadWatchTime(timedUid);
  const date = today();

  // one row per day and video
  const row = rows.find((r) => r.date === date && r.videoSlug === slug);
  if (row) row.seconds += seconds;
  else rows.push({ date, videoSlug: slug, seconds });

  try {
    localStorage.setItem(watchKey(timedUid), JSON.stringify(rows));
  } catch { }

  showWatchTime();
}

function formatTime(seconds) {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return "less than 1 min";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function showWatchTime() {
  if (!auth.currentUser || !currentItem) return;

  const rows = loadWatchTime(auth.currentUser.uid);
  const sum = (list) => list.reduce((total, r) => total + r.seconds, 0);

  const todayTotal = sum(rows.filter((r) => r.date === today()));
  const videoTotal = sum(rows.filter((r) => r.videoSlug === currentItem.slug));

  $("#watch-total").text(
    `Today: ${formatTime(todayTotal)} · This video: ${formatTime(videoTotal)}`,
  );
}

$video.on("playing", startTimer);
$video.on("pause waiting ended emptied error", stopTimer);
$video.on("loadedmetadata emptied", showWatchTime);
$video.on("timeupdate", () => {
  if (startedAt !== null && performance.now() - startedAt >= 5000) flushTimer();
});
window.addEventListener("pagehide", stopTimer);

// ---------- page ----------

$("#lesson").on("click", "#transcript p, #current-cue", function (event) {
  const $target = $(event.target);
  const $line = $(this);

  if ($target.is(".time")) return; // the timestamp still jumps and plays
  if (!$line.find(".word").length) return; // nothing to reveal

  // blurred line: pause and reveal it
  const isBlurred = $line.find(".word").css("filter") !== "none";

  if (isBlurred) {
    video.pause();
    $line.addClass("revealed");
    return;
  }

  // readable line: pause and look up the word
  if ($target.is(".word")) {
    const word = $target
      .text()
      .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    video.pause();
    console.log("Look up:", word);
  }
});

try {
  $endAction.val(localStorage.getItem("endAction") || "next");
} catch { }

$endAction.on("change", () => {
  try {
    localStorage.setItem("endAction", $endAction.val());
  } catch { }
});

try {
  $blurMode.val(localStorage.getItem("blurMode") || "all");
} catch { }

function applyBlur() {
  const mode = $blurMode.val();
  const blur = focusMode ? "none" : mode; // never blur in focus mode

  $("#lesson")
    .toggleClass("blurred", blur !== "none") // options 2 and 3
    .toggleClass("show-current", blur === "current"); // option 3 only

  $(".revealed").removeClass("revealed");

  try {
    localStorage.setItem("blurMode", mode);
  } catch { }
}

$blurMode.on("change", applyBlur);
applyBlur();

const MIN_SPEED = 0.5;
const MAX_SPEED = 2;
const SPEED_STEP = 0.05;

function setSpeed(rate) {
  const speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, rate)); // stay in range
  video.defaultPlaybackRate = speed; // kept when the video source changes
  video.playbackRate = speed;
  showSpeed(speed);
}

function showSpeed(speed) {
  $("#speed-value").text(speed.toFixed(2));
  $("#slower").prop("disabled", speed <= MIN_SPEED);
  $("#faster").prop("disabled", speed >= MAX_SPEED);
}

$("#slower").on("click", () => setSpeed(video.playbackRate - SPEED_STEP));
$("#faster").on("click", () => setSpeed(video.playbackRate + SPEED_STEP));

// also catches changes made in the video's own speed menu
$video.on("ratechange", () => {
  const speed = video.playbackRate;
  video.defaultPlaybackRate = speed;
  showSpeed(speed);
  try {
    localStorage.setItem("speed", speed);
  } catch { }
});

// restore the saved speed
let savedSpeed = 1;
try {
  savedSpeed = Number(localStorage.getItem("speed")) || 1;
} catch { }
setSpeed(savedSpeed);

const $showTranscript = $("#show-transcript");

function applyTranscript() {
  const checked = $showTranscript.prop("checked");
  const show = focusMode || checked; // always show it in focus mode

  $(".side").prop("hidden", !show);
  $(".columns").toggleClass("no-transcript", !show);

  try {
    localStorage.setItem("showTranscript", checked ? "yes" : "no");
  } catch { }
}

try {
  $showTranscript.prop(
    "checked",
    localStorage.getItem("showTranscript") !== "no",
  );
} catch { }

$showTranscript.on("change", () => {
  applyTranscript();

  // it couldn't scroll while hidden, so catch up now
  if (video.currentTime > 0) scrollToLine(video.currentTime);
});
applyTranscript();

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

applyFocus();
setTextSize(textSize);

async function loadPlaylist() {
  try {
    const data = await api(`/api/playlists/${encodeURIComponent(playlist)}`);
    videos = data.videos;
    $("#title").text(data.title);

    $("#playlist")
      .empty()
      .append(
        videos.map((item) =>
          $("<button>", {
            type: "button",
            text: item.title ?? item.slug,
            "data-slug": item.slug,
          }).on("click", () => selectVideo(item)),
        ),
      );

    $("#lesson").prop("hidden", false);
    const wanted = slug ?? read(lastVideoKey());
    const first = videos.find((v) => v.slug === wanted) ?? videos[0];
    if (first) await selectVideo(first);
    else $("#status").text("This playlist is empty.");
  } catch (error) {
    $("#status").text(
      error.status === 404
        ? "Playlist not found."
        : "Could not load the playlist.",
    );
    console.error(error);
  }
}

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
  await turnOffPush().catch(console.error); // no more chat notifications on this device
  signOut(auth);
});

onAuthStateChanged(auth, (user) => {
  if (!user) {
    video.pause();
    location.replace(
      `/?${new URLSearchParams({ next: location.pathname + location.search })}`,
    );
  } else if (!playlist) {
    location.replace("/");
  } else {
    loadPlaylist();
  }
});
