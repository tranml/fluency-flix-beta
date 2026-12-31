// A small chat for any page: a button in the corner that opens a panel.
// The page needs jQuery and small-chat.css.
import { auth } from "/firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import { createChatClient, errorText } from "/chat/chat-client.js";
import { closeNotification } from "/chat/push-client.js";

const HTML = `
<button type="button" id="sc-toggle" hidden>💬 Chat<b hidden></b></button>
<section id="sc-panel" aria-label="Small chat" hidden>
    <div class="sc-bar">
        <button type="button" id="sc-back" aria-label="All chats">←</button>
        <h2 id="sc-title"></h2>
        <a id="sc-full" target="_blank">Full chat</a>
        <button type="button" id="sc-close" aria-label="Close chat">✕</button>
    </div>
    <p id="sc-status" role="status"></p>
    <ul id="sc-chats"></ul>
    <div id="sc-open" hidden>
        <div class="sc-bar">
            <button type="button" id="sc-here"></button>
            <button type="button" id="sc-all"></button>
        </div>
        <ol id="sc-messages" role="log" aria-label="Messages"></ol>
        <div class="sc-bar" id="sc-reply" hidden>
            <span></span>
            <button type="button">Cancel</button>
        </div>
        <form id="sc-form">
            <textarea id="sc-text" rows="1" maxlength="4000" placeholder="Write a message..." aria-label="Message"></textarea>
            <button class="sc-primary">Send</button>
        </form>
    </div>
</section>`;

// 63 → "1:03"
const formatTime = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

const countText = (count) => (count > 99 ? "99+" : String(count));

// name: the text of the switch, such as "This lesson"
// getSource: where the user is now, such as { page: "home" }, or null if we don't know yet
// onTime: what to do when someone clicks on a time in this lesson
export function startSmallChat({ name, getSource, onTime }) {
    let me = null; // { id, username }
    let chats = [];
    let current = null; // the open chat: { id, title }
    let showAll = false; // false: only messages about this page
    let replyTo = null; // the message we are answering
    let unsent = null; // the last message that we tried to send
    let readUpTo = 0; // the last message that we told the server about
    let loadNumber = 0; // ignores slow answers for something the user already left
    let listNumber = 0;
    let listTimer;

    $("body").append(HTML);
    $("#sc-here").text(name);
    const scroller = $("#sc-messages")[0];

    // the topic of this page: "home" or "watch:<video slug>"
    function pageTopic() {
        const source = getSource();
        if (!source) return null;
        return source.page === "watch" ? `watch:${source.video}` : source.page;
    }

    const client = createChatClient({
        getSource,
        async onMessage(message) {
            if (message.chatId === current?.id && (showAll || message.topic === pageTopic())) {
                const wasAtEnd = isAtEnd();
                addMessage(message);
                if (wasAtEnd) scrollToEnd(); // don't move someone who is reading old messages
                await markRead(); // first this, then the list, so no number flashes
            }
            refreshChatsSoon();
        },
        onConnection(isOnline) {
            if (!isOnline) return;
            refreshChatsSoon();
            if (current) loadMessages(); // maybe we missed something
        },
    });

    const showStatus = (text) => $("#sc-status").text(text);

    function showError(error) {
        showStatus(errorText(error));
        console.error(error);
    }

    /* ---------- start ---------- */

    // a click on a notification opened this page: ?chat=5
    const url = new URL(location.href);
    const linkedChat = Number(url.searchParams.get("chat"));
    if (linkedChat) {
        url.searchParams.delete("chat"); // so a reload doesn't open it again
        history.replaceState(null, "", url);
    }

    onAuthStateChanged(auth, async (user) => {
        if (me && me.id !== user?.uid) return location.reload(); // logged out, or another account
        if (me || !user) return;
        try {
            me = await client.me();
            $("#sc-toggle").prop("hidden", false);
            if (!me.username) return showStatus("Open the full chat first, and choose a username there.");
            client.connect();
            await loadChats();
            if (linkedChat) openById(linkedChat);
        } catch (error) {
            console.error(error); // the page still works without the chat
        }
    });

    // a click on a notification while this page was already open
    navigator.serviceWorker?.addEventListener("message", ({ data }) => {
        if (data.openChat && me?.username) openById(data.openChat, data.topic !== pageTopic());
    });

    /* ---------- the panel ---------- */

    function openPanel(isOpen) {
        $("#sc-panel").prop("hidden", !isOpen);
        $("#sc-toggle").prop("hidden", isOpen);
        if (!isOpen) return $("#sc-toggle").trigger("focus");
        $("#sc-close").trigger("focus");
        if (current) {
            scrollToEnd();
            markRead();
        }
    }

    $("#sc-toggle").on("click", () => openPanel(true));
    $("#sc-close").on("click", () => openPanel(false));
    $("#sc-panel").on("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation(); // Escape also ends transcript focus; one thing at a time
        openPanel(false);
    });

    /* ---------- the list of chats ---------- */

    // many messages can arrive together; load the list once for all of them
    function refreshChatsSoon() {
        clearTimeout(listTimer);
        listTimer = setTimeout(() => loadChats().catch(console.error), 200);
    }

    async function loadChats() {
        const thisList = ++listNumber;
        const list = await client.chats();
        if (thisList !== listNumber) return; // a newer list is on its way
        chats = list;
        showChats();
    }

    function showChats() {
        const total = chats.reduce((sum, chat) => sum + chat.unread, 0);
        $("#sc-toggle b").prop("hidden", !total).text(countText(total));

        $("#sc-chats")
            .empty()
            .append(
                chats.map((chat) =>
                    $("<li>").append(
                        $("<button>", { type: "button" })
                            .append(
                                $("<span>", { text: `@${chat.title}` }),
                                chat.unread ? $("<b>", { text: countText(chat.unread) }) : null,
                            )
                            .on("click", () => openChat(chat)),
                    ),
                ),
            );

        // "All messages (2)": something is waiting that "This lesson" doesn't show
        const unread = chats.find((chat) => chat.id === current?.id)?.unread;
        $("#sc-all").text(unread && !showAll ? `All messages (${countText(unread)})` : "All messages");
        showBar();
    }

    // the title, and which parts of the panel are visible
    function showBar() {
        $("#sc-title").text(current ? `@${current.title}` : "Chats");
        $("#sc-full").attr("href", current ? `/chat/?open=${current.id}` : "/chat/");
        $("#sc-back, #sc-open").prop("hidden", !current);
        $("#sc-chats").prop("hidden", !!current);
        $("#sc-here").attr("aria-pressed", String(!showAll));
        $("#sc-all").attr("aria-pressed", String(showAll));
        if (me?.username && !current) showStatus(chats.length ? "" : "No chats yet. Start one in the full chat.");
    }

    $("#sc-back").on("click", () => {
        current = null;
        loadNumber++;
        showChats();
    });

    /* ---------- the conversation ---------- */

    function openChat(chat, all = false) {
        if (current?.id !== chat.id) $("#sc-text").val(""); // don't send a draft to the wrong person
        current = chat;
        showTopic(all);
    }

    function openById(id, all = false) {
        const chat = chats.find((chat) => chat.id === id);
        if (!chat) return;
        openPanel(true);
        openChat(chat, all);
    }

    // switch between "This lesson" and "All messages"
    function showTopic(all) {
        showAll = all;
        readUpTo = 0;
        setReply(null);
        $("#sc-messages").empty();
        showChats();
        loadMessages();
    }

    $("#sc-here").on("click", () => showTopic(false));
    $("#sc-all").on("click", () => showTopic(true));

    async function loadMessages() {
        const topic = pageTopic();
        if (!showAll && !topic) return; // the lesson isn't ready; pageChanged() will call us
        const thisLoad = ++loadNumber;
        try {
            const page = await client.messages(current.id, showAll ? {} : { topic });
            if (thisLoad !== loadNumber) return;
            const wasAtEnd = isAtEnd();
            page.messages.forEach(addMessage);
            $("#sc-form").prop("hidden", page.blocked);
            if (page.blocked) showStatus("You blocked this person. You can change that in the full chat.");
            else showStatus(page.messages.length ? "" : "No messages here yet. Write the first one!");
            if (wasAtEnd) scrollToEnd();
            await markRead();
        } catch (error) {
            if (thisLoad === loadNumber) showError(error);
        }
    }

    // "at 1:03": jumps in this lesson, or links to another one
    function placeOf(message) {
        if (message.source !== "watch") return null;
        const text = message.time === null ? message.sourceTitle : `at ${formatTime(message.time)}`;
        const isHere = `watch:${message.video}` === pageTopic();
        if (isHere && message.time !== null && onTime)
            return $("<button>", { type: "button", text }).on("click", () => onTime(message.time));
        if (isHere) return null;

        const lesson = new URLSearchParams({ playlist: message.playlist, slug: message.video });
        if (message.time) lesson.set("t", message.time);
        return $("<a>", { href: `/watch/?${lesson}`, text: message.sourceTitle });
    }

    function messageRow(message) {
        const $row = $("<li>", { "data-id": message.id }).toggleClass("sc-mine", message.senderId === me.id);
        if (message.replyToId)
            $row.append($("<p>", { class: "sc-quote", text: `@${message.replySender}: ${message.replyText}` }));
        return $row.append(
            $("<p>", { text: message.text }),
            $("<div>", { class: "sc-meta" }).append(
                placeOf(message),
                $("<button>", { type: "button", text: "Reply" }).on("click", () => setReply(message)),
            ),
        );
    }

    // put a message in its place; does nothing if it's already there
    function addMessage(message) {
        const rows = $("#sc-messages").children().toArray();
        if (rows.some((row) => Number(row.dataset.id) === message.id)) return;
        const next = rows.find((row) => Number(row.dataset.id) > message.id);
        if (next) messageRow(message).insertBefore(next);
        else $("#sc-messages").append(messageRow(message));
        if ($("#sc-form").is(":visible")) showStatus("");
    }

    const isAtEnd = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
    const scrollToEnd = () => (scroller.scrollTop = scroller.scrollHeight);

    // move my bookmark, if the newest messages are really on the screen
    async function markRead() {
        const lastId = Number($("#sc-messages").children().last().attr("data-id") ?? 0);
        const isLooking = !document.hidden && $("#sc-messages").is(":visible") && isAtEnd();
        if (!isLooking || lastId <= readUpTo) return;

        readUpTo = lastId;
        closeNotification(current.id).catch(console.error);
        try {
            await client.markRead(current.id, lastId, showAll ? undefined : pageTopic());
            refreshChatsSoon();
        } catch (error) {
            readUpTo = 0; // try again the next time something happens
            console.error(error);
        }
    }

    $("#sc-messages").on("scroll", markRead);

    // the user came back to this tab
    document.addEventListener("visibilitychange", () => {
        if (document.hidden || !me?.username) return;
        markRead();
        refreshChatsSoon();
    });

    /* ---------- sending ---------- */

    function setReply(message) {
        replyTo = message;
        $("#sc-reply").prop("hidden", !message);
        if (!message) return;
        $("#sc-reply span").text(`Reply to @${message.sender}: ${message.text}`);
        $("#sc-text").trigger("focus");
    }

    $("#sc-reply button").on("click", () => setReply(null));

    $("#sc-form").on("submit", async (event) => {
        event.preventDefault();
        const $send = $("#sc-form button");
        const text = $("#sc-text").val().trim();
        if (!text || $send.prop("disabled")) return;

        const chat = current;
        const replyToId = replyTo?.id ?? null;

        // same message as the failed one? then use the same ID, so it's saved only once
        const isRetry = unsent?.chatId === chat.id && unsent.text === text && unsent.replyToId === replyToId;
        if (!isRetry) unsent = { chatId: chat.id, text, replyToId, clientId: crypto.randomUUID() };

        $send.prop("disabled", true);
        try {
            const message = await client.send(chat.id, unsent);
            unsent = null;
            if (current?.id !== chat.id) return; // the user opened another chat meanwhile
            if ($("#sc-text").val().trim() === text) $("#sc-text").val("");
            if (replyTo?.id === replyToId) setReply(null);
            if (showAll || message.topic === pageTopic()) addMessage(message);
            scrollToEnd();
        } catch (error) {
            showError(error); // the text stays in the box, so the user can try again
        } finally {
            $send.prop("disabled", false);
        }
    });

    // Enter sends, Shift+Enter makes a new line
    $("#sc-text").on("keydown", (event) => {
        // isComposing: the keyboard is still building a letter, for example in Vietnamese
        if (event.key !== "Enter" || event.shiftKey || event.originalEvent.isComposing) return;
        event.preventDefault();
        $("#sc-form").trigger("submit");
    });

    showBar();

    return {
        // the page calls this when the user goes to another lesson without a reload
        pageChanged() {
            if (current && !showAll) showTopic(false);
        },
    };
}