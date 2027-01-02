import { auth } from "/firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import { chatName, createChatClient, errorText, guessReply, version } from "/chat/chat-client.js";
import {
    canPush,
    closeNotification,
    findDevice,
    needsHomeScreen,
    turnOffPush,
    turnOnPush,
} from "/chat/push-client.js";

let me = null; // { id, username }
let current = null; // the open chat: { id, title }
let topic = null; // the filter, or null to show everything
let replyTo = null; // the message we are answering
let editing = null; // my message that we are changing
let draft = ""; // what was in the box before we started to edit
let isWriting = false; // did we already guess the reply for the text in the box?
let unsent = null; // the last message that we tried to send
let loadNumber = 0; // ignores slow answers for a chat the user already left

let listTimer;
let listNumber = 0; // ignores an old list that arrives after a newer one

const client = createChatClient({
    getSource: () => ({ page: "chat" }),

    onMessage(message) {
        if (message.chatId === current?.id) {
            const wasAtEnd = isAtEnd();
            updateMessage(message);
            if (wasAtEnd) scrollToEnd(); // don't move someone who is reading old messages
            markRead();
        }
        refreshChatsSoon();
    },

    onConnection(isOnline) {
        $("#connection").text(isOnline ? "● Online" : "○ Connecting...");
        if (isOnline) refreshChatsSoon();
    },
});

// many messages can arrive together; load the list once for all of them
function refreshChatsSoon() {
    clearTimeout(listTimer);
    listTimer = setTimeout(() => loadChats().catch(console.error), 200);
}

function showError(error) {
    $("#status").text(errorText(error));
    console.error(error);
}

async function startChatting() {
    $("#username-form").prop("hidden", true);
    $("#chat-app").prop("hidden", false);
    $("#status").text(`You are @${me.username}`);
    client.connect();
    checkPush().catch(console.error);
    await loadChats();
    await openFromLink();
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
    const thisList = ++listNumber;
    const chats = await client.chats();
    if (thisList !== listNumber) return;

    // you are reading this chat right now, so don't flash a number for it
    const open = chats.find((chat) => chat.id === current?.id);
    if (open && isLooking()) open.unread = 0;
    showTotal(chats);
    $("#chats")
        .empty()
        .append(
            chats.map((chat) =>
                $("<li>").append(
                    $("<button>", { type: "button", "data-id": chat.id })
                        .append(
                            unreadBadge(chat.unread),
                            $("<strong>", { text: chatName(chat) }),
                            $("<span>", { text: lastLine(chat) }),
                        )
                        .on("click", () => openChat(chat)),
                ),
            ),
        );
    markCurrentChat();
}

// the newest message; in a group also who wrote it
function lastLine(chat) {
    if (chat.lastText === null) return "No messages yet";
    if (chat.kind !== "group") return chat.lastText;
    return `${chat.lastSender === me.username ? "You" : `@${chat.lastSender}`}: ${chat.lastText}`;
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

/* ---------- new group ---------- */

let unsentGroup = null; // the last group that we tried to create

function showGroupForm(isOpen) {
    $("#group-form").prop("hidden", !isOpen);
    $("#new-group").prop("hidden", isOpen);
    $(isOpen ? "#group-title" : "#new-group").trigger("focus");
}

$("#new-group").on("click", () => showGroupForm(true));
$("#cancel-group").on("click", () => showGroupForm(false));

$("#group-form").on("submit", async (event) => {
    event.preventDefault();
    const $create = $("#group-form .primary");
    if ($create.prop("disabled")) return;

    const title = $("#group-title").val().trim();
    const people = $("#group-people").val();

    // the same group as the failed one? then use the same ID, so it's created only once
    if (unsentGroup?.title !== title || unsentGroup.people !== people)
        unsentGroup = { title, people, clientId: crypto.randomUUID() };

    $create.prop("disabled", true);
    try {
        const chat = await client.createGroup({
            title,
            usernames: people.split(/[\s,]+/), // commas, spaces, or both
            clientId: unsentGroup.clientId,
        });
        unsentGroup = null;
        $("#group-title, #group-people").val("");
        $("#status").text(`You are @${me.username}`);
        showGroupForm(false);
        openChat(chat);
        await loadChats();
    } catch (error) {
        showError(error); // the form stays open, so the user can fix it
    } finally {
        $create.prop("disabled", false);
    }
});

/* ---------- conversation ---------- */

const formatDate = (time) =>
    new Date(time).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

// 63 → "1:03"
const formatTime = (seconds) =>
    `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

// "From Chat", or "From Chat, about 34. Br and Pr Blends part 1/5"
function sourceText(message) {
    let text = `From ${message.sourceTitle}`;
    if (message.time !== null) text += ` at ${formatTime(message.time)}`;
    if (message.topicTitle !== message.sourceTitle) text += `, about ${message.topicTitle}`;
    return text;
}

function messageRow(message) {
    const $meta = $("<div>", { class: "meta" }).append(
        $("<button>", { type: "button", text: sourceText(message), title: "Show only this topic" }).on(
            "click",
            () => openChat(current, { id: message.topic, title: message.topicTitle }),
        ),
    );

    if (message.source === "watch") {
        const lesson = new URLSearchParams({ playlist: message.playlist, slug: message.video });
        if (message.time) lesson.set("t", message.time);
        $meta.append($("<a>", { href: `/watch/?${lesson}`, text: "Open lesson" }));
    }

    $meta.append(
        $("<button>", { type: "button", text: "Reply" }).on("click", () => setReply(message)),
    );
    if (message.senderId === me.id)
        $meta.append(
            $("<button>", { type: "button", text: "Edit" }).on("click", () => startEdit(message)),
            $("<button>", { type: "button", text: "Delete" }).on("click", () => deleteMessage(message)),
        );
    $meta.append($("<span>", { text: formatDate(message.createdAt) + (message.editedAt ? ", edited" : "") }));

    const $row = $("<li>", { class: "message", "data-id": message.id }).data("message", message);
    $row.toggleClass("mine", message.senderId === me.id);
    if (message.chatTitle && message.senderId !== me.id)
        $row.append($("<strong>", { class: "sender", text: `@${message.sender}` }));
    if (message.deletedAt) return $row.addClass("deleted").append($("<p>", { text: "Message deleted" }));
    if (message.replyToId) $row.append($("<p>", { class: "quote", text: quoteText(message) }));

    return $row.append($("<p>", { text: message.text }), $meta);
}

// a message is never empty, so an empty text means that it was deleted
const quoteText = (message) => `@${message.replySender}: ${message.replyText || "Message deleted"}`;

function setReply(message) {
    const wasAtEnd = isAtEnd();
    replyTo = message;
    $("#reply-bar").prop("hidden", !message);
    if (message) {
        $("#reply-text").text(`Reply to @${message.sender}: ${message.text || "Message deleted"}`);
        $("#text").trigger("focus");
    }
    if (wasAtEnd) scrollToEnd(); // the bar takes some space
}

$("#cancel-reply").on("click", () => {
    setReply(null);
    $("#text").trigger("focus");
});

// the first letter of a new message: is it an answer to something from a lesson?
$("#text").on("input", () => {
    if (!$("#text").val()) return (isWriting = false);
    if (isWriting) return;
    isWriting = true; // guess only once, so "Not a reply" stays that way
    if (replyTo || editing) return;
    const messages = $("#messages").children().toArray().map((row) => $(row).data("message"));
    const question = guessReply(messages, me.id, "chat");
    if (question) setReply(question);
});

/* ---------- edit and delete ---------- */

function startEdit(message) {
    if (isBlocked) return $("#status").text("Unblock this person before you edit a message.");
    if (!editing) draft = $("#text").val(); // keep what they were writing
    editing = message;
    $("#edit-bar").prop("hidden", false);
    $("#send").text("Save");
    $("#text").val(message.text);
    // show what it answers now, in the same bar as always
    setReply(
        message.replyToId ? { id: message.replyToId, sender: message.replySender, text: message.replyText } : null,
    );
    $("#text").trigger("focus");
}

function stopEdit() {
    if (!editing) return;
    editing = null;
    isWriting = false;
    $("#edit-bar").prop("hidden", true);
    $("#send").text("Send");
    $("#text").val(draft);
    setReply(null);
}

$("#cancel-edit").on("click", stopEdit);

async function saveEdit(text) {
    const { id, chatId } = editing;
    $("#send").prop("disabled", true);
    try {
        const message = await client.edit(chatId, id, { text, replyToId: replyTo?.id ?? null });
        $("#status").text(`You are @${me.username}`);
        if (editing?.id === id) stopEdit();
        if (current.id === chatId) updateMessage(message);
        refreshChatsSoon();
    } catch (error) {
        showError(error); // the text stays in the box, so the user can try again
    } finally {
        $("#send").prop("disabled", false);
    }
}

async function deleteMessage(message) {
    if (!confirm("Delete this message for everyone in this chat?")) return;
    try {
        const deleted = await client.remove(message.chatId, message.id);
        if (current.id === message.chatId) updateMessage(deleted);
        refreshChatsSoon();
    } catch (error) {
        showError(error);
    }
}

$("#show-all").on("click", () => openChat(current));

// a message arrived: a new one, or a new version of an old one
function updateMessage(message) {
    if (message.deletedAt) {
        if (editing?.id === message.id) stopEdit();
        else if (replyTo?.id === message.id && !editing) setReply(null);
    }

    // answers show a piece of the question, so change that too
    for (const row of $("#messages").children().toArray()) {
        const answer = $(row).data("message");
        if (answer.replyToId !== message.id) continue;
        answer.replyText = message.text;
        $(row).find(".quote").text(quoteText(answer));
    }

    // too old for this page? then "Load older messages" will bring it
    const first = $("#messages").children().first().data("message");
    const isTooOld = !$("#older").prop("hidden") && message.id < first?.id;
    if (!isTooOld) addMessage(message);
}

// put a message in its place, or replace an older version of it
function addMessage(message) {
    const rows = $("#messages").children().toArray();
    const old = rows.find((row) => Number(row.dataset.id) === message.id);
    if (old && version(message) <= version($(old).data("message"))) return;
    if (topic && message.topic !== topic.id) return old?.remove(); // not part of this filter
    if (old) return $(old).replaceWith(messageRow(message));

    const next = rows.find((row) => Number(row.dataset.id) > message.id);
    if (next) messageRow(message).insertBefore(next);
    else $("#messages").append(messageRow(message));
}

const scroller = $("#scroller")[0];
const isAtEnd = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
const scrollToEnd = () => (scroller.scrollTop = scroller.scrollHeight);

// "3 people", and their names after a click
async function showMembers(chat) {
    const members = await client.members(chat.id);
    if (current?.id !== chat.id) return; // the user opened another chat meanwhile
    $("#members summary").text(`${members.length} people`);
    $("#members p").text(
        members.map(({ username, isOwner }) => `@${username}${isOwner ? " (owner)" : ""}`).join(", "),
    );
    $("#members").prop("hidden", false);
}

// newTopic: { id, title } to filter, or nothing to show all messages
async function openChat(chat, newTopic = null) {
    const thisLoad = ++loadNumber;
    readUpTo = 0;
    topic = newTopic;
    stopEdit();
    setReply(null);
    isWriting = false;
    $("#filter-bar").prop("hidden", !topic);
    $("#filter-text").text(topic ? `Only messages about: ${topic.title}` : "");
    if (current?.id !== chat.id) {
        $("#text").val(""); // don't send a draft to the wrong person
        $("#members").prop({ hidden: true, open: false });
    }
    current = chat;
    if (chat.kind === "group") showMembers(chat).catch(console.error);

    $("#no-chat").prop("hidden", true);
    $("#open-chat").prop("hidden", false);
    $("#chat-app").addClass("chat-open");
    $("#chat-title").text(chatName(chat));
    $("#block").prop("hidden", true); // until we know if this person is blocked
    $("#messages").empty();
    $("#older").prop("hidden", true);
    markCurrentChat();

    try {
        const page = await client.messages(chat.id, topic ? { topic: topic.id } : {});
        if (thisLoad !== loadNumber) return; // the user opened another chat meanwhile
        page.messages.forEach(addMessage);
        $("#older").prop("hidden", !page.hasMore);
        showBlocked(page.blocked);
        $("#block").prop("hidden", chat.kind === "group"); // you can only block a person
        scrollToEnd();
        markRead();
    } catch (error) {
        if (thisLoad === loadNumber) showError(error);
    }
}

$("#older").on("click", async () => {
    const thisLoad = loadNumber;
    const before = $("#messages").children().first().attr("data-id");
    $("#older").prop("disabled", true);
    try {
        const page = await client.messages(current.id, topic ? { before, topic: topic.id } : { before });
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

/* ---------- unread ---------- */

let readUpTo = 0; // the last message in the open chat that we told the server about

// can the user really see the newest messages of the open chat?
const isLooking = () =>
    !document.hidden && // this browser tab is in front
    !topic && // no filter is hiding messages
    $("#open-chat").is(":visible") && // on a phone, the chat list covers the chat
    isAtEnd();

// move my bookmark, if there is something new on the screen
async function markRead() {
    const lastId = Number($("#messages").children().last().attr("data-id") ?? 0);
    if (lastId <= readUpTo || !isLooking()) return;

    readUpTo = lastId;
    closeNotification(current.id).catch(console.error);
    try {
        await client.markRead(current.id, lastId);
        refreshChatsSoon();
    } catch (error) {
        readUpTo = 0; // try again the next time something happens
        console.error(error);
    }
}

// the number next to a chat, or nothing
const unreadBadge = (count) =>
    count ? $("<b>", { class: "unread", title: "Unread messages", text: count > 99 ? "99+" : count }) : null;

const pageTitle = document.title;

// "(3) Chat | FLUENCY FLIX BETA"
function showTotal(chats) {
    const total = chats.reduce((sum, chat) => sum + chat.unread, 0);
    document.title = total ? `(${total > 99 ? "99+" : total}) ${pageTitle}` : pageTitle;
}

$("#scroller").on("scroll", markRead);

// the user came back to this tab
document.addEventListener("visibilitychange", () => {
    if (document.hidden || !me?.username) return;
    markRead();
    refreshChatsSoon(); // maybe you read something on your phone meanwhile
});

/* ---------- notifications ---------- */

let isPushOn = false;

function showPushButton(isOn) {
    isPushOn = isOn;
    $("#push")
        .prop("hidden", !canPush && !needsHomeScreen)
        .text(isOn ? "🔕 Turn off notifications" : "🔔 Turn on notifications");
}

// runs each time the page opens
async function checkPush() {
    const device = await findDevice();
    showPushButton(!!device);
    // tell the server again: the address can change, or another person signed in here
    if (device) await client.savePushDevice(device.toJSON());
}

$("#push").on("click", async () => {
    if (needsHomeScreen)
        return $("#status").text(
            "On an iPhone or iPad: tap Share, then Add to Home Screen. Open Chat from there and press this button again.",
        );

    $("#push").prop("disabled", true);
    try {
        if (isPushOn) {
            await turnOffPush();
            showPushButton(false);
            $("#status").text(`You are @${me.username}`);
        } else {
            const device = await turnOnPush(client.pushKey);
            if (!device)
                return $("#status").text("Notifications are blocked. Allow them for this site in your browser's settings.");
            await client.savePushDevice(device.toJSON());
            showPushButton(true);
            $("#status").text("Notifications are on for this device.");
        }
    } catch (error) {
        showError(error);
    } finally {
        $("#push").prop("disabled", false);
    }
});

async function openChatById(id) {
    const chat = (await client.chats()).find((chat) => chat.id === id);
    if (chat) await openChat(chat);
}

// a click on a notification opened this page: /chat/?open=5
async function openFromLink() {
    const id = Number(new URLSearchParams(location.search).get("open"));
    if (!id) return;
    history.replaceState(null, "", "/chat/"); // so a reload doesn't open it again
    await openChatById(id);
}

// a click on a notification while this page was already open
navigator.serviceWorker?.addEventListener("message", ({ data }) => {
    if (data.openChat && me?.username) openChatById(data.openChat).catch(showError);
});

/* ---------- blocking ---------- */

let isBlocked = false; // did I block the person in the open chat?

// show the message box, or the note that says why it's gone
function showBlocked(blocked) {
    isBlocked = blocked;
    if (blocked) stopEdit();
    $("#block").text(blocked ? "Unblock" : "Block");
    $("#blocked-note").prop("hidden", !blocked);
    $("#send-form").prop("hidden", blocked);
}

$("#block").on("click", async () => {
    const chat = current;
    const block = !isBlocked;
    if (block && !confirm(`Block @${chat.title}? You won't be able to write to each other.`)) return;

    $("#block").prop("disabled", true);
    try {
        const { blocked } = await client.setBlocked(chat.id, block);
        $("#status").text(`You are @${me.username}`); // remove an old error
        if (current.id === chat.id) showBlocked(blocked); // the user may have opened another chat
    } catch (error) {
        showError(error);
    } finally {
        $("#block").prop("disabled", false);
    }
});

/* ---------- sending ---------- */

$("#send-form").on("submit", async (event) => {
    event.preventDefault();
    const text = $("#text").val().trim();
    if (!text || $("#send").prop("disabled")) return;
    if (editing) return saveEdit(text);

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
            if (editing) draft = ""; // they pressed Edit while this was sending
            else {
                if ($("#text").val().trim() === text) $("#text").val("");
                if ((replyTo?.id ?? null) === replyToId) setReply(null);
                isWriting = false;
            }
            if (topic && message.topic !== topic.id) {
                openChat(chat); // our message isn't part of this filter, so show everything
            } else {
                addMessage(message);
                scrollToEnd();
            }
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