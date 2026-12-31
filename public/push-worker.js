// The browser keeps this script and runs it when a notification arrives,
// also when our page is closed. It has no page, so there is no jQuery here.

self.addEventListener("push", (event) => {
    const { chatId, topic, url, title, body } = event.data.json();
    event.waitUntil(
        self.registration.showNotification(title, {
            body,
            icon: "/chat-icon.svg",
            tag: `chat-${chatId}`, // a new one replaces the old one of the same chat
            renotify: true, // but still makes a sound
            data: { chatId, topic, url },
        }),
    );
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    event.waitUntil(openChat(event.notification.data));
});

// use the chat page that is already open, or open a new one
async function openChat({ chatId, topic, url = `/chat/?open=${chatId}` }) {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const wanted = new URL(url, self.location.origin);
    // the same page, and for lessons also the same lesson
    const page = pages.find(({ url }) => {
        const { pathname, searchParams } = new URL(url);
        return pathname === wanted.pathname && searchParams.get("slug") === wanted.searchParams.get("slug");
    });
    if (!page) return self.clients.openWindow(url);
    page.postMessage({ openChat: chatId, topic });
    return page.focus();
}