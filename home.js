import { auth } from "/firebase.js";
import { turnOffPush } from "/chat/push-client.js";
import { startSmallChat } from "/chat/small-chat.js";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signOut,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";

const messages = {
  "auth/invalid-credential": "Wrong email or password.",
  "auth/email-already-in-use":
    "This email already has an account. Please sign in.",
  "auth/weak-password": "Please use a longer password.",
  "auth/invalid-email": "Please enter a valid email.",
  "auth/too-many-requests": "Too many attempts. Please try again later.",
};

// where to go after signing in (only our own /watch/ pages)
function nextPage() {
  const next = new URLSearchParams(location.search).get("next");
  if (!next) return null;
  const url = new URL(next, location.origin);
  const allowed =
    url.pathname.startsWith("/watch/") || url.pathname === "/stats/" || url.pathname === "/chat/";
  return url.origin === location.origin && allowed ? url.href : null;
}

async function loadCategories(user) {
  $("#status").text("Loading...");
  try {
    const token = await user.getIdToken();
    const categories = await $.ajax({
      url: "/api/categories",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (auth.currentUser !== user) return; // logged out while loading

    $("#categories")
      .empty()
      .append(
        categories.map((category) =>
          $("<section>").append(
            $("<h2>", { text: category.title }),
            $("<ul>").append(
              category.playlists.map((playlist) =>
                $("<li>").append(
                  $("<a>", {
                    href: `/watch/?${new URLSearchParams({ playlist: playlist.slug })}`,
                    text: playlist.title,
                  }),
                ),
              ),
            ),
          ),
        ),
      );
    $("#status").text(categories.length ? "" : "No playlists yet.");
  } catch (error) {
    $("#status").text("Could not load the playlists.");
    console.error(error);
  }
}

async function submitAuth(action) {
  $("#status").text("Please wait...");
  $("#auth-form button").prop("disabled", true);
  try {
    await action(auth, $("#email").val().trim(), $("#password").val());
    $("#password").val("");
  } catch (error) {
    $("#status").text(
      messages[error.code] ?? "Something went wrong. Please try again.",
    );
    console.error(error);
  } finally {
    $("#auth-form button").prop("disabled", false);
  }
}

$("#auth-form").on("submit", (event) => {
  event.preventDefault();
  submitAuth(signInWithEmailAndPassword);
});

$("#sign-up").on("click", () => {
  if ($("#auth-form")[0].reportValidity())
    submitAuth(createUserWithEmailAndPassword);
});

$("#reset-password").on("click", async () => {
  const emailInput = $("#email")[0];
  if (!emailInput.reportValidity()) return; // needs a valid email first

  $("#status").text("Please wait...");
  $("#auth-form button").prop("disabled", true);
  try {
    await sendPasswordResetEmail(auth, emailInput.value.trim());
    $("#status").text(
      "If an account exists for this email, we've sent a reset link. Check your spam folder too.",
    );
  } catch (error) {
    $("#status").text(
      messages[error.code] ?? "Something went wrong. Please try again.",
    );
    console.error(error);
  } finally {
    $("#auth-form button").prop("disabled", false);
  }
});

startSmallChat({ name: "This page", getSource: () => ({ page: "home" }) });

$("#log-out").on("click", async () => {
  await turnOffPush().catch(console.error); // no more chat notifications on this device
  signOut(auth);
});

onAuthStateChanged(auth, (user) => {
  if (user && nextPage()) return location.replace(nextPage());

  $("#auth-form").prop("hidden", !!user);
  $("#library").prop("hidden", !user);
  $("#user-email").text(user?.email ?? "");

  if (user) {
    loadCategories(user);
  } else {
    $("#categories").empty();
    $("#status").text("Please sign in.");
  }
});
