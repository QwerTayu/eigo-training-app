// 手元の入口を workerd で動かし、通知の登録・試しの通知・cron の通知を確かめる。push サービスは偽物。
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { TestHarness } from "wrangler";
import { startFakeLlm, type FakeLlm } from "./testing/fake-llm.ts";
import { startApp } from "./testing/local.ts";
import { type KeyPair, toBase64Url } from "./web-push.ts";

const ORIGIN = "http://127.0.0.1:8787";
// RFC 8291 の付録 A の端末の鍵。形が合えばよい。
const P256DH = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const AUTH = "BTBZMqHH6r4Tts7J_aSIgg";
const PHONE = "https://web.push.apple.com/phone-1";
const GONE = "https://web.push.apple.com/gone-1";

let app: TestHarness;
let fake: FakeLlm;

/** 試しの送り主の鍵。テストの中で作り、vars に渡す。 */
async function vapidVars() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as KeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const publicKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  return { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: jwk.d ?? "", VAPID_SUBJECT: "https://example.com" };
}

let publicKey = "";

beforeAll(async () => {
  fake = await startFakeLlm();
  const vars = await vapidVars();
  publicKey = vars.VAPID_PUBLIC_KEY;
  app = await startApp({ main: "src/worker/dev.ts", vars: { ANTHROPIC_BASE_URL: fake.url, ...vars } });
}, 60_000);
afterAll(async () => {
  await app.close();
  await fake.close();
});
beforeEach(async () => {
  const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
  await storage.exec("DELETE FROM push_subscriptions");
  await storage.exec("DELETE FROM reminders_sent");
  await storage.exec("DELETE FROM logs");
  fake.requests.length = 0;
});

function send(path: string, init: { method?: string; body?: unknown } = {}) {
  const { method = "GET", body } = init;
  const fromPage = method === "GET" ? { "Sec-Fetch-Site": "same-origin" } : { Origin: ORIGIN };
  return app.getWorker().fetch(`${ORIGIN}${path}`, {
    method,
    headers: { "CF-Connecting-IP": "127.0.0.1", ...fromPage },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const subscribe = (endpoint: string) => send("/api/push/subscription", { method: "PUT", body: { endpoint, keys: { p256dh: P256DH, auth: AUTH } } });
const pushes = () => fake.requests.filter(({ path }) => path.startsWith("/push?")).map(({ path }) => new URLSearchParams(path.slice(6)).get("endpoint"));

async function setReminders(reminders: string[]) {
  const settings = (await (await send("/api/settings")).json()) as Record<string, unknown>;
  expect((await send("/api/settings", { method: "PUT", body: { ...settings, reminders } })).status).toBe(200);
}

/** 東京の 2026-12-09 の `hour`:`minute` に cron が起きたことにする。 */
const cronAt = (hour: number, minute: number) =>
  app.getWorker().scheduled({ scheduledTime: new Date(Date.UTC(2026, 11, 9, hour - 9, minute)), cron: "*/5 * * * *" });

describe("/api/push", () => {
  test("送り主の公開鍵を返す", async () => {
    expect(await (await send("/api/push")).json()).toEqual({ publicKey });
  });

  test("端末を登録して試しに送ると、包んだ本文を VAPID で名乗って、その端末にだけ送る", async () => {
    expect((await subscribe(PHONE)).status).toBe(204);
    expect((await subscribe("https://web.push.apple.com/other")).status).toBe(204);
    const response = await send("/api/push/test", { method: "POST", body: { endpoint: PHONE } });
    expect(await response.json()).toEqual({ result: "sent" });
    expect(pushes()).toEqual([PHONE]);
    const [request] = fake.requests.filter(({ path }) => path.startsWith("/push?"));
    expect(request?.headers["content-encoding"]).toBe("aes128gcm");
    expect(request?.headers.topic).toBe("daily-reminder");
    expect(request?.headers.authorization).toMatch(new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${publicKey}$`));
  });

  test("知らない送り先には送らず 404。外すと、もう送らない", async () => {
    expect((await send("/api/push/test", { method: "POST", body: { endpoint: PHONE } })).status).toBe(404);
    await subscribe(PHONE);
    expect((await send("/api/push/subscription", { method: "DELETE", body: { endpoint: PHONE } })).status).toBe(204);
    expect((await send("/api/push/test", { method: "POST", body: { endpoint: PHONE } })).status).toBe(404);
    expect(pushes()).toEqual([]);
  });

  test("push サービスが 410 を返した端末は、帳面からも消す", async () => {
    await subscribe(GONE);
    expect(await (await send("/api/push/test", { method: "POST", body: { endpoint: GONE } })).json()).toEqual({ result: "gone" });
    expect((await send("/api/push/test", { method: "POST", body: { endpoint: GONE } })).status).toBe(404);
  });

  test("決めた push サービスでない送り先と、形の違う鍵は 400 で断る", async () => {
    expect((await subscribe("https://example.com/push")).status).toBe(400);
    const badKeys = await send("/api/push/subscription", { method: "PUT", body: { endpoint: PHONE, keys: { p256dh: "x", auth: AUTH } } });
    expect(badKeys.status).toBe(400);
  });
});

describe("cron の通知", () => {
  test("時刻を過ぎて目標に届いていなければ、全部の端末に 1 度だけ送る", async () => {
    await setReminders(["06:00", "21:00"]);
    await subscribe(PHONE);
    await subscribe("https://web.push.apple.com/tablet");
    await cronAt(5, 55);
    expect(pushes()).toEqual([]);
    await cronAt(6, 0);
    expect(pushes().toSorted()).toEqual([PHONE, "https://web.push.apple.com/tablet"]);
    await cronAt(6, 5);
    expect(pushes()).toHaveLength(2);
  });

  test("目標に届いていれば送らず、その時刻はもう扱ったとする", async () => {
    await setReminders(["06:00"]);
    await subscribe(PHONE);
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    for (const item of ["shadowing", "ja-to-en"]) {
      await storage.exec("INSERT INTO logs (day, item_id, unit, amount, created_at) VALUES ('2026-12-09', ?, 'minutes', 10, 0)", item);
    }
    await cronAt(6, 0);
    expect(pushes()).toEqual([]);
    expect(await storage.exec("SELECT time FROM reminders_sent WHERE day = '2026-12-09'")).toEqual([{ time: "06:00" }]);
  });

  test("時刻がなければ送らない", async () => {
    await setReminders([]);
    await subscribe(PHONE);
    await cronAt(6, 0);
    expect(pushes()).toEqual([]);
  });
});
