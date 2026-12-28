import { auth } from "/firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";

const DAYS = 360;
const dateKey = (date) => date.toLocaleDateString("en-CA"); // same format as watch.js

function loadRows(uid) {
  try {
    const data = JSON.parse(localStorage.getItem(`watch:${uid}`));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function formatTime(seconds) {
  if (seconds <= 0) return "no watching";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return "less than 1 min";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const level = (seconds) =>
  seconds <= 0
    ? 0
    : seconds < 300
      ? 1
      : seconds < 900
        ? 2
        : seconds < 1800
          ? 3
          : 4;

function render(uid) {
  const totals = new Map(); // date → seconds, all videos together
  for (const row of loadRows(uid)) {
    totals.set(
      row.date,
      (totals.get(row.date) ?? 0) + (Number(row.seconds) || 0),
    );
  }

  // oldest first; noon avoids daylight saving surprises
  const days = Array.from({ length: DAYS }, (_, i) => {
    const date = new Date();
    date.setHours(12, 0, 0, 0);
    date.setDate(date.getDate() - (DAYS - 1 - i));
    return { date, seconds: totals.get(dateKey(date)) ?? 0 };
  });

  // empty cells so the first day lands on its weekday (Monday on top)
  const blanks = (days[0].date.getDay() + 6) % 7;
  const cells = Array.from({ length: blanks }, () => $("<span>"));

  for (const { date, seconds } of days) {
    const label = `${date.toLocaleDateString("en-US", { dateStyle: "medium" })}: ${formatTime(seconds)}`;
    cells.push(
      $("<button>", {
        type: "button",
        class: `day l${level(seconds)}`,
        title: label,
        "aria-label": label,
      }).on("click", () => $("#detail").text(label)),
    );
  }
  $("#heatmap").empty().append(cells);

  // a month name above the week where each month starts
  const months = days
    .filter((d) => d.date.getDate() === 1)
    .map((d) => {
      const week = Math.floor((blanks + days.indexOf(d)) / 7) + 1;
      return $("<span>", {
        text: d.date.toLocaleDateString("en-US", { month: "short" }),
      }).css("grid-column", week);
    });
  $("#months").empty().append(months);

  // streak: days in a row, up to today (today may still be empty)
  let streak = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i].seconds > 0) streak++;
    else if (i < days.length - 1) break;
  }

  const total = days.reduce((sum, d) => sum + d.seconds, 0);
  const active = days.filter((d) => d.seconds > 0).length;
  $("#summary").text(
    total > 0
      ? `Last ${DAYS} days: ${formatTime(total)} · Active days: ${active} · Current streak: ${streak}`
      : "No watch time yet. Watch a video to start filling your map.",
  );

  $("#status").text("");
  $("#stats").prop("hidden", false);
  $("#scroller").scrollLeft($("#scroller")[0].scrollWidth); // show the latest days
}

onAuthStateChanged(auth, (user) => {
  if (user) render(user.uid);
  else location.replace("/?next=/stats/");
});
