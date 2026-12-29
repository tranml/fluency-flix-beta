import { auth } from "/firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import { createChatClient, errorText } from "/chat/chat-client.js";

let me = null; // { id, username }
let current = null; // the open chat: { id, title }
let topic = null; // the filter, or null to show everything
let replyTo = null; // the message we are answering
let unsent = null; // the last message that we tried to send
let loadNumber = 0; // ignores slow answers for a chat the user already left

const client = createChatClient({ getSource: () => ({ page: "chat" }) });

function showError(error) {
    $("#status").text(errorText(error));
    console.error(error);
}

async function startChatting() {
    $("#username-form").prop("hidden", true);
    $("#chat-app").prop("hidden", false);
    $("#status").text(`You are @${me.username}`);
    await loadChats();
}

onAuthStateChanged(auth, async (user) => {
    if (!user) return location.replace(`/?${new URLSearchParams({ next: "/chat/" })}`);
    if (me && me.id !== user.uid) return location.reload(); // another account
    if (me) return;

    try {
        me = await client.me();
        if (me.username) return await startChatting();
        $("#status").text("");
        $("#username-form").prop("hidden", false);
    } catch (error) {
        showError(error);
    }
});

$("#username-form").on("submit", async (event) => {
    event.preventDefault();
    try {
        me = await client.setUsername($("#username").val());
        await startChatting();
    } catch (error) {
        showError(error);
    }
});

/* ---------- chat list ---------- */

async function loadChats() {
    const chats = await client.chats();
    $("#chats")
        .empty()
        .append(
            chats.map((chat) =>
                $("<li>").append(
                    $("<button>", { type: "button", "data-id": chat.id })
                        .append(
                            $("<strong>", { text: `@${chat.title}` }),
                            $("<span>", { text: chat.lastText ?? "No messages yet" }),
                        )
                        .on("click", () => openChat(chat)),
                ),
            ),
        );
    markCurrentChat();
}

function markCurrentChat() {
    $("#chats button").removeAttr("aria-current");
    if (current) $(`#chats button[data-id="${current.id}"]`).attr("aria-current", "true");
}

$("#dm-form").on("submit", async (event) => {
    event.preventDefault();
    try {
        const chat = await client.openDm($("#dm-username").val());
        $("#dm-username").val("");
        $("#status").text(`You are @${me.username}`);
        openChat(chat);
        await loadChats();
    } catch (error) {
        showError(error);
    }
});

/* ---------- conversation ---------- */

const formatDate = (time) =>
    new Date(time).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

function messageRow(message) {
    return $("<li>", { class: "message", "data-id": message.id })
        .toggleClass("mine", message.senderId === me.id)
        .append(
            $("<p>", { text: message.text }),
            $("<div>", { class: "meta" }).append($("<span>", { text: formatDate(message.createdAt) })),
        );
}

// put a message in its place; does nothing if it's already on the page
function addMessage(message) {
    const rows = $("#messages").children().toArray();
    if (rows.some((row) => Number(row.dataset.id) === message.id)) return;

    const next = rows.find((row) => Number(row.dataset.id) > message.id);
    if (next) messageRow(message).insertBefore(next);
    else $("#messages").append(messageRow(message));
}

const scroller = $("#scroller")[0];
const isAtEnd = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
const scrollToEnd = () => (scroller.scrollTop = scroller.scrollHeight);

async function openChat(chat) {
    const thisLoad = ++loadNumber;
    if (current?.id !== chat.id) $("#text").val(""); // don't send a draft to the wrong person
    current = chat;

    $("#no-chat").prop("hidden", true);
    $("#open-chat").prop("hidden", false);
    $("#chat-app").addClass("chat-open");
    $("#chat-title").text(`@${chat.title}`);
    $("#messages").empty();
    $("#older").prop("hidden", true);
    markCurrentChat();

    try {
        const page = await client.messages(chat.id);
        if (thisLoad !== loadNumber) return; // the user opened another chat meanwhile
        page.messages.forEach(addMessage);
        $("#older").prop("hidden", !page.hasMore);
        scrollToEnd();
    } catch (error) {
        if (thisLoad === loadNumber) showError(error);
    }
}

$("#older").on("click", async () => {
    const thisLoad = loadNumber;
    const before = $("#messages").children().first().attr("data-id");
    $("#older").prop("disabled", true);
    try {
        const page = await client.messages(current.id, { before });
        if (thisLoad !== loadNumber) return;
        const oldHeight = scroller.scrollHeight;
        const oldTop = scroller.scrollTop;
        page.messages.forEach(addMessage);
        $("#older").prop("hidden", !page.hasMore);
        // keep the reader's place while rows appear above it
        scroller.scrollTop = oldTop + scroller.scrollHeight - oldHeight;
    } catch (error) {
        showError(error);
    } finally {
        $("#older").prop("disabled", false);
    }
});

$("#back").on("click", () => $("#chat-app").removeClass("chat-open"));

/* ---------- sending ---------- */

$("#send-form").on("submit", async (event) => {
    event.preventDefault();
    const text = $("#text").val().trim();
    if (!text || $("#send").prop("disabled")) return;

    const chat = current;
    const replyToId = replyTo?.id ?? null;

    // same message as the failed one? then use the same ID, so it's saved only once
    const isRetry =
        unsent?.chatId === chat.id && unsent.text === text && unsent.replyToId === replyToId;
    if (!isRetry) unsent = { chatId: chat.id, text, replyToId, clientId: crypto.randomUUID() };

    $("#send").prop("disabled", true);
    try {
        const message = await client.send(chat.id, unsent);
        unsent = null;
        $("#status").text(`You are @${me.username}`);

        if (current.id === chat.id) {
            if ($("#text").val().trim() === text) $("#text").val("");
            addMessage(message);
            scrollToEnd();
        }
        await loadChats();
    } catch (error) {
        showError(error); // the text stays in the box, so the user can try again
    } finally {
        $("#send").prop("disabled", false);
    }
});

// Enter sends, Shift+Enter makes a new line
$("#text").on("keydown", (event) => {
    // isComposing: the keyboard is still building a letter, for example in Vietnamese
    if (event.key !== "Enter" || event.shiftKey || event.originalEvent.isComposing) return;
    event.preventDefault();
    $("#send-form").trigger("submit");
});