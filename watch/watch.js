import { auth } from "/firebase.js";
import {
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";

const $video = $("#video-player");
const video = $video[0];

const videoErrors = {
  1: "Loading was cancelled.",
  2: "A network problem interrupted the video. Check your connection.",
  3: "The video file is damaged or can't be decoded.",
  4: "The video wasn't found, or this format isn't supported.",
};

$video.on("error", () => {
  const error = video.error;
  if (!error) return;

  $("#status").text(videoErrors[error.code] ?? "This video can't be played.");
  console.error("Video error", error.code, error.message, video.currentSrc);
});

const $endAction = $("#end-action");

try {
  $endAction.val(localStorage.getItem("endAction") || "next");
} catch {}

$endAction.on("change", () => {
  try {
    localStorage.setItem("endAction", $endAction.val());
  } catch {}
});

// /watch/?playlist=unit-34&slug=unit-34-2-5
const params = new URLSearchParams(location.search);
const playlist = params.get("playlist");
const slug = params.get("slug");
let currentItem = null;

async function api(path) {
  const token = await auth.currentUser.getIdToken();
  return $.ajax({ url: path, headers: { Authorization: `Bearer ${token}` } });
}

function playClip(clip, $bar) {
  $video.off(".range");
  $("#clips progress")
    .filter((i, bar) => bar.value < 100)
    .val(0);
  // $("#clips progress").val(0); // reset all the bars

  video.currentTime = clip.start;
  video.play();

  $video.on("timeupdate.range", function () {
    const percent =
      ((video.currentTime - clip.start) / (clip.end - clip.start)) * 100;
    $bar.val(Math.max(0, Math.min(100, percent)));

    if (video.currentTime >= clip.end) {
      if ($("#loop-clip").prop("checked")) {
        video.currentTime = clip.start; // play it again
      } else {
        video.pause();
        $video.off(".range");
      }
    }
  });
}

async function selectVideo(item) {
  currentItem = item;
  $video.off(".range");
  video.pause();
  $video.removeAttr("src");
  video.load();
  $("#clips").empty();
  $("#status").text("Loading...");

  $video.off(".cues");
  $("#transcript").empty();

  $("#playlist button").prop("disabled", false);
  $(`#playlist button[data-slug="${item.slug}"]`).prop("disabled", true);

  try {
    // use the public URL if there is one, otherwise get a signed R2 link
    const url =
      item.fileUrl ??
      (await api(`/api/videos/${encodeURIComponent(item.slug)}/play`)).url;
    if (currentItem !== item) return false; // another video was picked

    video.src = url;
    loadTranscript(item).catch(console.error);
    history.replaceState(
      null,
      "",
      `?${new URLSearchParams({ playlist, slug: item.slug })}`,
    );

    $("#clips").append(
      item.clips.map((clip) => {
        const $bar = $("<progress>", { max: 100, value: 0 });
        const $button = $("<button>", { type: "button", text: clip.title }).on(
          "click",
          () => playClip(clip, $bar),
        );

        return $("<div>", { class: "clip" }).append($button, $bar);
      }),
    );
    $("#status").text("");
    return true;
  } catch (error) {
    if (currentItem === item) {
      $("#status").text("Could not load the video.");
      $("#playlist button").prop("disabled", false); // allow retry
    }
    console.error(error);
    return false;
  }
}

async function loadPlaylist() {
  try {
    const { title, videos } = await api(
      `/api/playlists/${encodeURIComponent(playlist)}`,
    );
    $("#title").text(title);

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

    // what should play on end
    $video.off(".playlist").on("ended.playlist", async () => {
      const action = $endAction.val();

      if (action === "repeat") {
        video.currentTime = 0;
        video.play();
      } else if (action === "next") {
        const next = videos[(videos.indexOf(currentItem) + 1) % videos.length];
        if (next && (await selectVideo(next))) video.play();
      }
      // "pause": do nothing, the video has already stopped
    });

    $("#lesson").prop("hidden", false);
    const first = videos.find((v) => v.slug === slug) ?? videos[0];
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

async function loadTranscript(item) {
  const cues = await api(`/api/videos/${encodeURIComponent(item.slug)}/cues`);
  if (currentItem !== item) return; // user switched videos

  const rows = cues.map((cue) => {
    const time = new Date(cue.start * 1000).toISOString().slice(14, 19);
    const $time = $("<span>", { class: "time", text: time }).on("click", () => {
      $video.off(".range"); // leave any clip
      video.currentTime = cue.start;
      video.play();
    });

    const words = cue.text
      .split(/\s+/)
      .flatMap((word) => [$("<span>", { class: "word", text: word }), " "]);

    return $("<p>").append($time, words);
  });
  $("#transcript").empty().append(rows);

  $video.on("timeupdate.cues", () => {
    const t = video.currentTime;
    cues.forEach((cue, i) =>
      rows[i].toggleClass("active", t >= cue.start && t < cue.end),
    );
  });
}

$("#transcript").on("click", ".word", function () {
  const word = $(this)
    .text()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  video.pause();
  console.log("Look up:", word);
});

$("#log-out").on("click", () => signOut(auth));

onAuthStateChanged(auth, (user) => {
  if (!user) {
    // sign in on the home page, then come back here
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
