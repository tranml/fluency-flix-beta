// Talks to the chat server. It never touches the HTML, so any page can use it.
import { auth } from "/firebase.js";

async function api(path, data) {
  const token = await auth.currentUser.getIdToken();
  return $.ajax({
    url: `/api/chat${path}`,
    method: data ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}` },
    ...(data && { contentType: "application/json", data: JSON.stringify(data) }),
  });
}

// the server's own words if it sent any, or a general message
export const errorText = (error) =>
  error.responseJSON?.error ?? "Something went wrong. Please try again.";

// "👥 Unit 34" for a group, "@mai" for a person
export const chatName = (chat) => (chat.kind === "group" ? `👥 ${chat.title}` : `@${chat.title}`);

// the higher number is the newer copy of a message; deleted always wins
export const version = (message) => (message.deletedAt ? Infinity : (message.editedAt ?? 0));

// The user starts to write. Are they answering something about another page?
// messages: what is on the screen, oldest first
// here: the topic that a message gets without a reply
export function guessReply(messages, myId, here) {
  const visible = messages.filter((message) => !message.deletedAt);
  const topic = visible.at(-1)?.topic; // what the conversation is about now
  if (!topic || topic === here || topic === "chat") return null;
  return visible.findLast((message) => message.topic === topic && message.senderId !== myId) ?? null;
}

// getSource says where the user is now, for example { page: "chat" }
// onMessage(message) runs for each new message; the same one can come twice
// onConnection(isOnline) runs when the live connection opens or closes
export function createChatClient({ getSource, onMessage, onConnection }) {
  let socket = null; // the open WebSocket, or null
  let connecting = false;
  let tries = 0;
  let retryTimer;
  let pingTimer;
  let gotPong = true;
  let watched = null; // { chatId, lastId }: the open chat, and the last message we loaded

  async function connect() {
    if (socket || connecting) return;
    connecting = true;
    clearTimeout(retryTimer);
    try {
      const ticket = await api("/ticket", {});
      const url = `${location.origin.replace("http", "ws")}/chat-ws?${new URLSearchParams(ticket)}`;
      const newSocket = new WebSocket(url);
      newSocket.onopen = () => opened(newSocket);
      newSocket.onclose = () => closed(newSocket);
      newSocket.onmessage = ({ data }) => {
        if (data === "pong") gotPong = true;
        else onMessage(JSON.parse(data));
      };
    } catch (error) {
      console.warn("Chat could not connect", error);
      connecting = false;
      retryLater();
    }
  }

  function opened(newSocket) {
    socket = newSocket;
    connecting = false;
    tries = 0;
    gotPong = true;
    pingTimer = setInterval(checkAlive, 25_000);
    onConnection(true);
    catchUp();
  }

  function closed(oldSocket) {
    if (socket && socket !== oldSocket) return; // an old one that we already replaced
    if (!socket && !connecting) return; // we already know
    socket = null;
    connecting = false;
    clearInterval(pingTimer);
    onConnection(false);
    retryLater();
  }

  // 1, 2, 4... up to 30 seconds; the random part stops everyone from retrying together
  function retryLater() {
    const wait = Math.min(30_000, 1000 * 2 ** tries++);
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, wait * (0.5 + Math.random() / 2));
  }

  function checkAlive() {
    if (!gotPong) return reconnect();
    gotPong = false;
    socket.send("ping");
  }

  function reconnect() {
    const oldSocket = socket;
    if (!oldSocket) return;
    closed(oldSocket);
    oldSocket.close();
  }

  // get the messages that we missed in the open chat
  async function catchUp() {
    const chat = watched;
    if (!chat || chat.lastId === null) return;
    try {
      let page;
      do {
        page = await api(`/chats/${chat.chatId}/messages?after=${chat.lastId}`);
        if (chat !== watched) return; // the user opened another chat
        for (const message of page.messages) {
          chat.lastId = Math.max(chat.lastId, message.id);
          onMessage(message);
        }
      } while (page.hasMore);

      // maybe someone edited or deleted something meanwhile, so look at the newest page again
      const newest = await api(`/chats/${chat.chatId}/messages`);
      if (chat === watched) newest.messages.forEach((message) => onMessage(message));
    } catch (error) {
      console.warn("Chat could not catch up", error);
      reconnect(); // connecting again also tries this again
    }
  }

  // the newest messages of a chat; remembers the last one for catchUp
  async function openMessages(chatId) {
    const chat = (watched = { chatId, lastId: null });
    const wasOnline = !!socket;
    const page = await api(`/chats/${chatId}/messages`);
    chat.lastId = page.messages.at(-1)?.id ?? 0;
    if (!wasOnline && socket) catchUp(); // we connected while this was loading
    return page;
  }

  // the browser tells us when the internet goes away or comes back
  window.addEventListener("offline", reconnect);
  window.addEventListener("online", () => {
    tries = 0;
    connect();
  });

  return {
    connect,
    me: () => api("/me"),
    setUsername: (username) => api("/me", { username }),
    chats: () => api("/chats"),
    openDm: (username) => api("/dms", { username }),
    createGroup: ({ title, usernames, clientId }) => api("/groups", { title, usernames, clientId }),
    members: (chatId) => api(`/chats/${chatId}/members`),
    setBlocked: (chatId, blocked) => api(`/chats/${chatId}/block`, { blocked }),
    // topic: only if the page shows one topic and hides the others
    markRead: (chatId, lastId, topic) => api(`/chats/${chatId}/read`, { lastId, topic }),
    edit: (chatId, id, { text, replyToId }) => api(`/chats/${chatId}/messages/${id}/edit`, { text, replyToId }),
    remove: (chatId, id) => api(`/chats/${chatId}/messages/${id}/delete`, {}),
    pushKey: () => api("/push"),
    savePushDevice: (device) => api("/push", device),

    // options: { before, topic }
    messages: (chatId, options = {}) =>
      options.before || options.topic
        ? api(`/chats/${chatId}/messages?${new URLSearchParams(options)}`)
        : openMessages(chatId),

    send: (chatId, { text, clientId, replyToId }) =>
      api(`/chats/${chatId}/messages`, { text, clientId, replyToId, source: getSource() }),
  };
}