// 本番の入口を workerd で動かし、Access の JWT がなければ /api に届かないことを確かめる。
// 本物と違うのは、Access の公開鍵を testing/access.ts が答えることと、vars だけ。
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { TestHarness } from "wrangler";
import { FakeAccess, makeSigningKey, signedWithPublicKey, unsigned } from "./testing/access.ts";
import { startApp } from "./testing/local.ts";

const ORIGIN = "https://eigo.example.com";
const access = new FakeAccess();
let restore: () => void;
let app: TestHarness;

beforeAll(async () => {
  restore = access.install();
  // ANTHROPIC_BASE_URL は手元の入口だけが読む。本番の入口では効かないことを確かめるために置く。
  app = await startApp({
    vars: { ACCESS_TEAM_DOMAIN: access.teamDomain, ACCESS_AUD: access.audience, ANTHROPIC_BASE_URL: "http://127.0.0.1:9" },
  });
}, 60_000);
afterAll(async () => {
  await app.close();
  restore();
});

function send(path: string, token: string | null, init: { method?: string; body?: unknown; on?: TestHarness } = {}) {
  const { method = "GET", body, on = app } = init;
  return on.getWorker().fetch(`${ORIGIN}${path}`, {
    method,
    headers: { Origin: ORIGIN, ...(token === null ? {} : { "Cf-Access-Jwt-Assertion": token }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function expectSignIn(response: Response) {
  expect([response.status, await response.json()]).toEqual([401, { reason: "signIn" }]);
}

async function expectForbidden(response: Response, what = "") {
  expect([response.status, await response.json()], what).toEqual([403, { reason: "forbidden" }]);
}

/** サービストークンの Client ID の形をした、その場で作る値。 */
const clientId = () => `${randomBytes(16).toString("hex")}.access`;

describe("本番の入口", () => {
  test("Access が出した JWT があれば、今日の画面を返す", async () => {
    const response = await send("/api/today", await access.token());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ minutes: 0, goal: 20 });
  });

  test("JWT がなければ、どの経路も 401 で、記録もメニューも変わらない", async () => {
    await expectSignIn(await send("/api/today", null));
    await expectSignIn(await send("/api/nothing", null));
    await expectSignIn(await send("/api/log", null, { method: "POST", body: { itemId: "shadowing", amount: 10 } }));
    await expectSignIn(await send("/api/menu", null, { method: "PUT", body: [] }));
    await expectSignIn(await send("/api/cards/generate", null, { method: "POST", body: {} }));
    await expectSignIn(await send("/api/settings", null, { method: "PUT", body: { provider: "qwen", scenes: ["店で頼む"] } }));
    expect(await (await send("/api/today", await access.token())).json()).toMatchObject({ minutes: 0 });
  });

  test("宛先・出どころ・期限・署名のどれかが違う JWT は 401", async () => {
    const now = Math.floor(Date.now() / 1000);
    const good = await access.token();
    const wrong = [
      await access.token({ claims: { aud: ["f".repeat(64)] } }),
      await access.token({ claims: { iss: "https://other-team.cloudflareaccess.com" } }),
      await access.token({ claims: { exp: now - 60 } }),
      await access.token({ claims: { exp: undefined } }),
      await access.token({ key: makeSigningKey("current") }),
      await access.token({ alg: "RS512" }),
      unsigned(good),
      signedWithPublicKey(good, access.key),
      "not-a-jwt",
    ];
    for (const token of wrong) await expectSignIn(await send("/api/today", token));
  });

  test("Claude の鍵の secret がなければ、文を作る仕事を並べずに 500 の misconfigured。ANTHROPIC_BASE_URL は効かない", async () => {
    const token = await access.token();
    const response = await send("/api/cards/generate", token, { method: "POST", body: {} });
    expect([response.status, await response.json()]).toEqual([
      500,
      { reason: "misconfigured", problem: "Set the ANTHROPIC_API_KEY secret with wrangler secret put" },
    ]);
    expect(await (await send("/api/cards/session", token)).json()).toMatchObject({ job: null, cardCount: 0 });
  });

  test("ログインした人は、日報も読める", async () => {
    const response = await send("/api/report", await access.token());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ lines: ["英語の練習はまだ"] });
  });

  test("ACCESS_REPORT_CLIENT_ID を書かなければ、どのサービストークンも日報を読めない", async () => {
    await expectForbidden(await send("/api/report", await access.serviceToken(clientId())));
    await expectForbidden(await send("/api/today", await access.serviceToken(clientId())));
  });

  test("email も common_name もない JWT は、どの経路にも 403", async () => {
    const token = await access.token({ claims: { email: undefined } });
    await expectForbidden(await send("/api/report", token));
    await expectForbidden(await send("/api/today", token));
  });

  test("公開鍵を取れなければ、通さずに 503", async () => {
    // 公開鍵を覚えていない、新しい Worker で確かめる。
    const fresh = await startApp({ vars: { ACCESS_TEAM_DOMAIN: access.teamDomain, ACCESS_AUD: access.audience } });
    access.broken = () => new Response("", { status: 500 });
    try {
      const response = await send("/api/today", await access.token(), { on: fresh });
      expect([response.status, await response.json()]).toEqual([503, { reason: "unavailable" }]);
    } finally {
      access.broken = null;
      await fresh.close();
    }
  }, 60_000);

  test("wrangler.example.jsonc の例の値のままなら、確かめる前に 500 の misconfigured", async () => {
    const asShipped = await startApp();
    try {
      const response = await send("/api/today", await access.token(), { on: asShipped });
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ reason: "misconfigured" });
    } finally {
      await asShipped.close();
    }
  }, 60_000);
});

describe("日報を読むサービストークン", () => {
  const reportClient = clientId();
  let reporting: TestHarness;

  beforeAll(async () => {
    reporting = await startApp({
      vars: { ACCESS_TEAM_DOMAIN: access.teamDomain, ACCESS_AUD: access.audience, ACCESS_REPORT_CLIENT_ID: reportClient },
    });
  }, 60_000);
  afterAll(() => reporting.close());

  test("ACCESS_REPORT_CLIENT_ID のサービストークンは、日報を読める", async () => {
    const token = await access.serviceToken(reportClient);
    const today = await send("/api/report", token, { on: reporting });
    expect(today.status).toBe(200);
    expect(await today.json()).toMatchObject({ lines: ["英語の練習はまだ"], numbers: { minutes: 0 } });
    const past = await send("/api/report?day=2026-01-05", token, { on: reporting });
    expect([past.status, await past.json()]).toMatchObject([200, { day: "2026-01-05", lines: ["英語の練習はお休み"] }]);
  });

  test("日報のほかは、読むのも書くのも 403 で、記録もメニューも変わらない", async () => {
    const token = await access.serviceToken(reportClient);
    const person = await access.token();
    const menuBefore = await (await send("/api/menu", person, { on: reporting })).json();
    for (const path of ["/api/today", "/api/history", "/api/recordings", "/api/sources", "/api/sources/shadowing", "/api/materials/shadowing", "/api/menu"]) {
      await expectForbidden(await send(path, token, { on: reporting }), path);
    }
    for (const path of ["/api/settings", "/api/cards/session", "/api/jobs/1", "/api/nothing", "/api/report/", "/api/REPORT"]) {
      await expectForbidden(await send(path, token, { on: reporting }), path);
    }
    const writes = [
      ["POST", "/api/log", { itemId: "shadowing", amount: 10 }],
      ["PUT", "/api/menu", []],
      ["POST", "/api/records/reset", {}],
      ["POST", "/api/cards/generate", {}],
      ["POST", "/api/materials/shadowing/find", { asked: true }],
      ["POST", "/api/report", {}],
    ] as const;
    for (const [method, path, body] of writes) {
      await expectForbidden(await send(path, token, { method, body, on: reporting }), `${method} ${path}`);
    }
    expect(await (await send("/api/today", person, { on: reporting })).json()).toMatchObject({ minutes: 0 });
    expect(await (await send("/api/menu", person, { on: reporting })).json()).toEqual(menuBefore);
  });

  test("ほかのサービストークンは、日報も 403", async () => {
    await expectForbidden(await send("/api/report", await access.serviceToken(clientId()), { on: reporting }));
  });

  test("common_name があれば、email があってもサービストークンとして扱う", async () => {
    const token = await access.serviceToken(reportClient, { claims: { email: "someone@example.com" } });
    await expectForbidden(await send("/api/today", token, { on: reporting }));
    expect((await send("/api/report", token, { on: reporting })).status).toBe(200);
  });

  test("署名や宛先の違うサービストークンの JWT は 401", async () => {
    await expectSignIn(await send("/api/report", await access.serviceToken(reportClient, { key: makeSigningKey("current") }), { on: reporting }));
    const otherApp = await access.serviceToken(reportClient, { claims: { aud: ["f".repeat(64)] } });
    await expectSignIn(await send("/api/report", otherApp, { on: reporting }));
  });
});
