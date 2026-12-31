// The browser keeps this script and runs it when a notification arrives,
// also when our page is closed. It has no page, so there is no jQuery here.

self.addEventListener("push", (event) => {
    const { chatId, title, body } = event.data.json();
    event.waitUntil(
        self.registration.showNotification(title, {
            body,
            icon: "/chat-icon.svg",
            tag: `chat-${chatId}`, // a new one replaces the old one of the same chat
            renotify: true, // but still makes a sound
            data: { chatId },
        }),
    );
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    event.waitUntil(openChat(event.notification.data.chatId));
});

// use the chat page that is already open, or open a new one
async function openChat(chatId) {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const page = pages.find((page) => new URL(page.url).pathname === "/chat/");
    if (!page) return self.clients.openWindow(`/chat/?open=${chatId}`);
    page.postMessage({ openChat: chatId });
    return page.focus();
}