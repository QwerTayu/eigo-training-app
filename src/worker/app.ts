import { type Day, dayAt } from "../domain/day.ts";
import { ITEM_ID, MAX_AMOUNT, parseMenu } from "../domain/menu.ts";
import { InvalidInput, readInteger, readMatching, readRecord } from "../domain/parse.ts";
import { ConfigError, readConfig } from "./config.ts";
import type { Notebook, Outcome } from "./notebook.ts";

export interface Env {
  /** wrangler.jsonc の vars。 */
  readonly TIME_ZONE?: unknown;
  readonly ACCESS_TEAM_DOMAIN?: unknown;
  readonly ACCESS_AUD?: unknown;
  readonly NOTEBOOK: DurableObjectNamespace<Notebook>;
}

/** 通してよければ null、通さなければ返す答え。 */
export type Admit = (request: Request, env: Env) => Promise<Response | null>;

/** 断るわけと HTTP の番号。画面は本文の `reason` を見る。 */
const STATUS = {
  /** Access のログインがないか、切れている。 */
  signIn: 401,
  /** ほかのページから来た。 */
  foreignPage: 403,
  notFound: 404,
  methodNotAllowed: 405,
  badRequest: 400,
  /** メニューにない練習。 */
  unknownItem: 400,
  /** 今日のその練習の、最後の記録ではない。 */
  notUndoable: 409,
  misconfigured: 500,
  /** 答えられなかった。Access の公開鍵を取れないときも、ここに入る。 */
  unavailable: 503,
} as const;

type Reason = keyof typeof STATUS;

export function refuse(reason: Reason, problem?: string): Response {
  return Response.json(problem === undefined ? { reason } : { reason, problem }, { status: STATUS[reason] });
}

/** すべての答えに付けるヘッダー。画面のファイルに付けるものは、src/web/public/_headers にある。 */
const HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
};

interface Call {
  readonly request: Request;
  readonly notebook: DurableObjectStub<Notebook>;
  readonly today: Day;
}

type Handler = (call: Call) => Promise<Response>;

const ROUTES: ReadonlyMap<string, Readonly<Record<string, Handler>>> = new Map([
  ["/api/today", { GET: async ({ notebook, today }) => Response.json(await notebook.today(today)) }],
  [
    "/api/log",
    {
      POST: async ({ request, notebook, today }) => {
        const { itemId, amount } = readRecord(await readBody(request), "the body");
        const id = readMatching(itemId, "itemId", ITEM_ID, "a menu item id");
        return answer(await notebook.log(today, id, readInteger(amount, "amount", 1, MAX_AMOUNT), Date.now()));
      },
    },
  ],
  [
    "/api/log/undo",
    {
      POST: async ({ request, notebook, today }) => {
        const { entryId } = readRecord(await readBody(request), "the body");
        return answer(await notebook.undo(today, readInteger(entryId, "entryId", 1, Number.MAX_SAFE_INTEGER)));
      },
    },
  ],
  [
    "/api/menu",
    {
      GET: async ({ notebook }) => Response.json(await notebook.menu()),
      PUT: async ({ request, notebook }) => Response.json(await notebook.replaceMenu(parseMenu(await readBody(request)))),
    },
  ],
]);

/** メニューを入れ替えても収まる大きさ。 */
const MAX_BODY = 64 * 1024;

/** `/api` の入口。`admit` が通さないリクエストには、設定も帳面も触らせない。 */
export function createApp(admit: Admit): ExportedHandler<Env> {
  const respond = async (request: Request, env: Env): Promise<Response> => {
    const url = new URL(request.url);
    const refusal = await admit(request, env);
    if (refusal) return refusal;
    const route = ROUTES.get(url.pathname);
    if (!route) return refuse("notFound");
    const handler = Object.hasOwn(route, request.method) ? route[request.method] : undefined;
    if (!handler) return new Response(null, { status: STATUS.methodNotAllowed, headers: { Allow: Object.keys(route).join(", ") } });
    // 書き換えるリクエストは、このアプリのページからだけ受ける。
    if (request.method !== "GET" && request.headers.get("Origin") !== url.origin) return refuse("foreignPage");
    const { timeZone } = readConfig(env);
    const notebook = env.NOTEBOOK.get(env.NOTEBOOK.idFromName("me"));
    return handler({ request, notebook, today: dayAt(Date.now(), timeZone) });
  };

  return {
    async fetch(request, env) {
      const response = await respond(request, env).catch(explainFailure);
      const fresh = new Response(response.body, response);
      for (const [name, value] of Object.entries(HEADERS)) fresh.headers.set(name, value);
      return fresh;
    },
  };
}

async function readBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new InvalidInput(`Keep the body under ${MAX_BODY} characters`);
  try {
    return JSON.parse(text);
  } catch {
    throw new InvalidInput("Send the body as JSON");
  }
}

function answer(outcome: Outcome): Response {
  return "view" in outcome ? Response.json(outcome.view) : refuse(outcome.refused);
}

function explainFailure(error: unknown): Response {
  if (error instanceof InvalidInput) return refuse("badRequest", error.message);
  console.error(`Couldn't answer the request: ${error}`);
  return error instanceof ConfigError ? refuse("misconfigured", error.message) : refuse("unavailable");
}
