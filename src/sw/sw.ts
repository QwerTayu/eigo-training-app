// 画面の外枠（ページ・スクリプト・スタイル・アイコン）だけを取っておき、電波がなくても開けるようにする。
import { strategyFor } from "./shell.ts";

declare const self: ServiceWorkerGlobalScope;

const CACHE = "shell-v1";

self.addEventListener("install", () => void self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const strategy = strategyFor(event.request, self.location.origin);
  if (strategy === null) return;
  event.respondWith(strategy === "cache-first" ? cacheFirst(event.request) : networkFirst(event.request));
});

/** 転送（Access のログインなど）や失敗の答えは取っておかない。 */
async function keep(request: Request, response: Response): Promise<void> {
  if (response.ok && response.type === "basic" && !response.redirected) {
    await (await caches.open(CACHE)).put(request, response.clone());
  }
}

async function networkFirst(request: Request): Promise<Response> {
  try {
    const response = await fetch(request);
    await keep(request, response);
    return response;
  } catch (error) {
    const kept = (await caches.match(request)) ?? (request.mode === "navigate" ? await caches.match("/") : undefined);
    if (kept) return kept;
    throw error;
  }
}

async function cacheFirst(request: Request): Promise<Response> {
  const kept = await caches.match(request);
  if (kept) return kept;
  const response = await fetch(request);
  await keep(request, response);
  return response;
}

/** Worker が送った通知を出す。本文は domain の ReminderMessage の形で、tag が同じ通知は前のものを置き換える。 */
self.addEventListener("push", (event) => {
  const message = readMessage(event.data);
  event.waitUntil(self.registration.showNotification(message.title, { body: message.body, tag: message.tag, data: { url: "/" } }));
});

/** 通知を押したら、開いている画面を前に出し、なければ今日の画面を開く。 */
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (open) return void (await open.focus());
      await self.clients.openWindow("/");
    })(),
  );
});

/** 届いた本文を読む。形が違っても、通知は出す（iPhone は、通知を出さない push を続けると止める）。 */
function readMessage(data: PushMessageData | null): { title: string; body: string; tag: string } {
  const fallback = { title: "英語の練習", body: "今日の練習を開く", tag: "daily-reminder" };
  try {
    const value: unknown = data?.json();
    if (typeof value !== "object" || value === null) return fallback;
    const { title, body, tag } = value as Record<string, unknown>;
    return {
      title: typeof title === "string" ? title : fallback.title,
      body: typeof body === "string" ? body : fallback.body,
      tag: typeof tag === "string" ? tag : fallback.tag,
    };
  } catch {
    return fallback;
  }
}
