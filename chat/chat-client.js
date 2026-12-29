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

// getSource says where the user is now, for example { page: "chat" }
export function createChatClient({ getSource }) {
  return {
    me: () => api("/me"),
    setUsername: (username) => api("/me", { username }),
    chats: () => api("/chats"),
    openDm: (username) => api("/dms", { username }),

    // options: { before, topic }
    messages: (chatId, options = {}) =>
      api(`/chats/${chatId}/messages?${new URLSearchParams(options)}`),

    send: (chatId, { text, clientId, replyToId }) =>
      api(`/chats/${chatId}/messages`, { text, clientId, replyToId, source: getSource() }),
  };
}