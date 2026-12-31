// Notifications on this device. It never touches the HTML, so any page can use it.

export const canPush =
    "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

// iPhones and iPads can do it only from the Home Screen. (iPads say that they are a Mac)
export const needsHomeScreen =
    !canPush &&
    (/iPhone|iPad/.test(navigator.userAgent) ||
        (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

// this browser's subscription, or null if notifications are off
export async function findDevice() {
    if (!canPush) return null;
    const registration = await navigator.serviceWorker.getRegistration();
    return (await registration?.pushManager.getSubscription()) ?? null;
}

// asks the user; gives null if they say no
export async function turnOnPush(getKey) {
    // ask first: some browsers allow the question only directly after a click
    if ((await Notification.requestPermission()) !== "granted") return null;

    await navigator.serviceWorker.register("/push-worker.js");
    const { pushManager } = await navigator.serviceWorker.ready;
    await (await pushManager.getSubscription())?.unsubscribe(); // maybe it used an old key

    const { key } = await getKey();
    return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

// the server notices it the next time it sends something, and forgets this device
export async function turnOffPush() {
    await (await findDevice())?.unsubscribe();
}

// the user reads this chat, so its notification can go away
export async function closeNotification(chatId) {
    if (!canPush) return;
    const registration = await navigator.serviceWorker.getRegistration();
    const open = (await registration?.getNotifications({ tag: `chat-${chatId}` })) ?? [];
    open.forEach((notification) => notification.close());
}