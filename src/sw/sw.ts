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
