import { parseCardReply } from "../domain/again-reasons.ts";
import { parsePartLog } from "../domain/book.ts";
import { MAX_CALL_ITEMS, parseCallCards } from "../domain/call-notes.ts";
import { type CardCheckId, MAX_CHECK_MS, parseAttempts } from "../domain/card-checks.ts";
import type { CardId } from "../domain/cards.ts";
import { type Day, dayAt, parseDay } from "../domain/day.ts";
import type { JobId } from "../domain/jobs.ts";
import { ITEM_ID, MAX_AMOUNT, parseMenu } from "../domain/menu.ts";
import { InvalidInput, readInteger, readMatching, readRecord } from "../domain/parse.ts";
import { MAX_RECORDING_MS, MIN_RECORDING_MS, type RecordingId } from "../domain/recordings.ts";
import type { PictureId } from "../domain/pictures.ts";
import { clockAt } from "../domain/reminders.ts";
import { parseSettings } from "../domain/settings.ts";
import { parseSourceLog, parseSourceUrl } from "../domain/sources.ts";
import { durationMs, parseWav, SAMPLE_RATE } from "../domain/wav.ts";
import { ConfigError, readConfig } from "./config.ts";
import type { LlmEnv } from "./llm.ts";
import type { CallNotesOutcome, CardCheckOutcome, JobOutcome, MaterialsOutcome, Notebook, Outcome, RecordingOutcome, TestPushOutcome } from "./notebook.ts";
import type { TranscriberEnv } from "./transcriber.ts";
import { parseEndpoint, parseSubscription } from "./web-push.ts";

export interface Env extends LlmEnv, TranscriberEnv {
  /** wrangler.jsonc の vars。 */
  readonly TIME_ZONE?: unknown;
  readonly NOTEBOOK_NAME?: unknown;
  readonly ACCESS_TEAM_DOMAIN?: unknown;
  readonly ACCESS_AUD?: unknown;
  readonly ACCESS_REPORT_CLIENT_ID?: unknown;
  /** 通知を送る鍵。公開鍵と連絡先は vars、秘密鍵は secret。 */
  readonly VAPID_PUBLIC_KEY?: unknown;
  readonly VAPID_PRIVATE_KEY?: unknown;
  readonly VAPID_SUBJECT?: unknown;
  /** 手元の入口（dev.ts）だけが読む。Claude への頼みを、手元の偽の LLM に送る。 */
  readonly ANTHROPIC_BASE_URL?: unknown;
  /** 手元の入口（dev.ts）だけが読む。録音の文字起こしを、手元の偽の whisper に送る。 */
  readonly WHISPER_URL?: unknown;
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
  /** Access の JWT は正しいが、この経路には通さない。サービストークンで読めるのは、決めたものの GET /api/report だけ。 */
  forbidden: 403,
  notFound: 404,
  methodNotAllowed: 405,
  badRequest: 400,
  /** メニューにない練習。 */
  unknownItem: 400,
  /** その練習の区切りにない区切り。 */
  unknownPart: 400,
  /** 設定にない録音のお題。 */
  unknownTopic: 400,
  /** 絵のお題なのに、見せられる絵がまだない。 */
  noPicture: 409,
  /** 確かめるカードが、どれも帳面にない。 */
  unknownCard: 400,
  /** 今日のその練習の、最後の記録ではない。 */
  notUndoable: 409,
  /** 教材の候補は、今日はもう探した。 */
  searchedToday: 409,
  /** 試しに送る端末を、帳面が知らない。 */
  notSubscribed: 404,
  /** 通知の鍵（VAPID_PUBLIC_KEY）を設定していない。 */
  pushOff: 409,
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
  /** 経路の `:name` に当たった部分。 */
  readonly params: Readonly<Record<string, string | undefined>>;
}

/** 外の日報の仕組みが読む、1 日の練習。 */
export const REPORT_PATH = "/api/report";

type Handler = (call: Call) => Promise<Response>;
type Route = readonly [URLPattern, Readonly<Record<string, Handler>>];

const route = (pathname: string, handlers: Readonly<Record<string, Handler>>): Route => [new URLPattern({ pathname }), handlers];

const ROUTES: readonly Route[] = [
  route("/api/today", { GET: async ({ notebook, today }) => Response.json(await notebook.today(today)) }),
  route("/api/log", {
    POST: async ({ request, notebook, today }) => {
      const { itemId, amount, source, difficulty, part } = readRecord(await readBody(request), "the body");
      const id = readMatching(itemId, "itemId", ITEM_ID, "a menu item id");
      const minutes = readInteger(amount, "amount", 1, MAX_AMOUNT);
      return answer(await notebook.log(today, id, minutes, Date.now(), parseSourceLog(source, difficulty), parsePartLog(part)));
    },
  }),
  route("/api/call-notes", {
    POST: async ({ request, notebook, today }) => {
      const { itemIds, minutes, cards } = readRecord(await readBody(request), "the body");
      if (!Array.isArray(itemIds) || itemIds.length === 0 || itemIds.length > MAX_CALL_ITEMS) {
        throw new InvalidInput(`Write itemIds as a list of 1 to ${MAX_CALL_ITEMS} menu item ids`);
      }
      const ids = itemIds.map((id: unknown, i) => readMatching(id, `itemIds[${i}]`, ITEM_ID, "a menu item id"));
      if (new Set(ids).size !== ids.length) throw new InvalidInput("Give each item in itemIds once");
      const amount = readInteger(minutes, "minutes", 1, MAX_AMOUNT);
      return answerCallNotes(await notebook.addCallNotes(today, ids, amount, parseCallCards(cards, "cards"), Date.now()));
    },
  }),
  route("/api/log/undo", {
    POST: async ({ request, notebook, today }) => {
      const { entryId } = readRecord(await readBody(request), "the body");
      return answer(await notebook.undo(today, readInteger(entryId, "entryId", 1, Number.MAX_SAFE_INTEGER)));
    },
  }),
  route("/api/records/reset", {
    POST: async ({ notebook, today }) => Response.json(await notebook.resetRecords(today)),
  }),
  route("/api/sources", {
    GET: async ({ request, notebook }) => {
      const url = new URL(request.url).searchParams.get("url");
      return Response.json(await notebook.sources(url === null ? null : parseSourceUrl(url, "url")));
    },
  }),
  route("/api/sources/:item", {
    GET: async ({ notebook, today, params }) =>
      Response.json(await notebook.itemSources(readMatching(params.item, "item", ITEM_ID, "a menu item id"), today)),
  }),
  route("/api/materials/:item", {
    GET: async ({ notebook, today, params }) => {
      const view = await notebook.materials(readMatching(params.item, "item", ITEM_ID, "a menu item id"), today);
      return view ? Response.json(view) : refuse("unknownItem");
    },
  }),
  route("/api/materials/:item/find", {
    POST: async ({ request, notebook, today, params }) => {
      const itemId = readMatching(params.item, "item", ITEM_ID, "a menu item id");
      const { asked } = readRecord(await readBody(request), "the body");
      if (typeof asked !== "boolean") throw new InvalidInput("Set asked to true or false");
      return answerMaterials(await notebook.findMaterials(itemId, today, Date.now(), asked));
    },
  }),
  route("/api/menu", {
    GET: async ({ notebook }) => Response.json(await notebook.menu()),
    PUT: async ({ request, notebook }) => Response.json(await notebook.replaceMenu(parseMenu(await readBody(request)))),
  }),
  route("/api/cards/session", { GET: async ({ notebook, today }) => Response.json(await notebook.cardSession(today)) }),
  route("/api/cards/:id(\\d{1,15})/review", {
    POST: async ({ request, notebook, today, params }) => {
      const reply = parseCardReply(await readBody(request));
      const session = await notebook.reviewCard(today, Number(params.id) as CardId, reply, Date.now());
      return session ? Response.json(session) : refuse("notFound");
    },
  }),
  route("/api/cards/generate", {
    POST: async ({ request, notebook, today }) => {
      const { replaceUnseen = false } = readRecord(await readBody(request), "the body");
      if (typeof replaceUnseen !== "boolean") throw new InvalidInput("Set replaceUnseen to true or false");
      return answerJob(await notebook.generateCards(today, Date.now(), replaceUnseen));
    },
  }),
  route("/api/jobs/:id(\\d{1,15})", {
    GET: async ({ notebook, params }) => {
      const job = await notebook.job(Number(params.id) as JobId);
      return job ? Response.json(job) : refuse("notFound");
    },
  }),
  route("/api/recordings", {
    GET: async ({ notebook }) => Response.json(await notebook.recordings()),
    POST: async ({ request, notebook, today }) => {
      const query = new URL(request.url).searchParams;
      const topic = readMatching(query.get("topic"), "topic", ITEM_ID, "a topic id");
      const source = query.get("source");
      const picture = query.get("picture");
      const pictureId = picture === null ? null : (readInteger(Number(picture), "picture", 1, Number.MAX_SAFE_INTEGER) as PictureId);
      const audio = await readAudio(request, MAX_AUDIO);
      const length = durationMs(parseWav(audio));
      if (length < MIN_RECORDING_MS || length > MAX_RECORDING_MS + RECORDING_SLACK_MS) {
        throw new InvalidInput(`Keep the recording between ${MIN_RECORDING_MS / 1000} and ${MAX_RECORDING_MS / 1000} seconds`);
      }
      const sourceUrl = source === null ? null : parseSourceUrl(source, "source");
      return answerRecording(await notebook.addRecording(today, topic, audio, length, Date.now(), sourceUrl, pictureId));
    },
  }),
  route("/api/recordings/:id(\\d{1,15})", {
    GET: async ({ notebook, params }) => {
      const view = await notebook.recording(Number(params.id) as RecordingId);
      return view ? Response.json(view) : refuse("notFound");
    },
  }),
  route("/api/recordings/:id(\\d{1,15})/retry", {
    POST: async ({ notebook, params }) => {
      const view = await notebook.retryRecording(Number(params.id) as RecordingId, Date.now());
      return view ? Response.json(view, { status: 202 }) : refuse("notFound");
    },
  }),
  route("/api/card-checks", {
    POST: async ({ request, notebook, today }) => {
      const cards = readJson(new URL(request.url).searchParams.get("cards") ?? "", "cards");
      const audio = await readAudio(request, MAX_CHECK_AUDIO);
      const length = durationMs(parseWav(audio));
      if (length < MIN_RECORDING_MS || length > MAX_CHECK_MS + RECORDING_SLACK_MS) {
        throw new InvalidInput(`Keep the recording between ${MIN_RECORDING_MS / 1000} and ${MAX_CHECK_MS / 1000} seconds`);
      }
      const attempts = parseAttempts(cards, "cards", length + RECORDING_SLACK_MS);
      return answerCheck(await notebook.addCardCheck(today, attempts, audio, length, Date.now()));
    },
  }),
  route("/api/card-checks/:id(\\d{1,15})", {
    GET: async ({ notebook, params }) => {
      const view = await notebook.cardCheck(Number(params.id) as CardCheckId);
      return view ? Response.json(view) : refuse("notFound");
    },
  }),
  route("/api/card-checks/:id(\\d{1,15})/retry", {
    POST: async ({ notebook, params }) => {
      const view = await notebook.retryCardCheck(Number(params.id) as CardCheckId, Date.now());
      return view ? Response.json(view, { status: 202 }) : refuse("notFound");
    },
  }),
  route(REPORT_PATH, {
    GET: async ({ request, notebook, today }) => {
      const day = new URL(request.url).searchParams.get("day");
      return Response.json(await notebook.report(day === null ? today : readReportDay(day, today), today));
    },
  }),
  route("/api/pictures/current", { GET: async ({ notebook }) => Response.json(await notebook.currentPicture(Date.now())) }),
  route("/api/pictures/skip", { POST: async ({ notebook }) => Response.json(await notebook.skipPicture(Date.now())) }),
  route("/api/pictures/review/skip", { POST: async ({ notebook }) => Response.json(await notebook.skipReview(Date.now())) }),
  route("/api/pictures/:id(\\d{1,15})/image", {
    GET: async ({ notebook, params }) => {
      const painting = await notebook.pictureImage(Number(params.id) as PictureId);
      return painting ? new Response(painting.bytes, { headers: { "Content-Type": painting.mediaType } }) : refuse("notFound");
    },
  }),
  route("/api/push", { GET: async ({ notebook }) => Response.json({ publicKey: await notebook.pushKey() }) }),
  route("/api/push/subscription", {
    PUT: async ({ request, notebook }) => {
      await notebook.subscribe(parseSubscription(await readBody(request)), Date.now());
      return new Response(null, { status: 204 });
    },
    DELETE: async ({ request, notebook }) => {
      const { endpoint } = readRecord(await readBody(request), "the body");
      await notebook.unsubscribe(parseEndpoint(endpoint, "endpoint"));
      return new Response(null, { status: 204 });
    },
  }),
  route("/api/push/test", {
    POST: async ({ request, notebook, today }) => {
      const { endpoint } = readRecord(await readBody(request), "the body");
      return answerPush(await notebook.testPush(parseEndpoint(endpoint, "endpoint"), today, Date.now()));
    },
  }),
  route("/api/history", { GET: async ({ notebook, today }) => Response.json(await notebook.history(today)) }),
  route("/api/settings", {
    GET: async ({ notebook }) => Response.json(await notebook.settings()),
    PUT: async ({ request, notebook }) => Response.json(await notebook.replaceSettings(parseSettings(await readBody(request)))),
  }),
];

/** メニューを入れ替えても収まる大きさ。 */
const MAX_BODY = 64 * 1024;
/** 画面は MAX_RECORDING_MS で止めるが、止めるまでに少し延びることがある。 */
const RECORDING_SLACK_MS = 1000;
/** 長さが `ms` までの WAV の大きさの上限。見出しと、`ms` に RECORDING_SLACK_MS を足した長さの音。 */
const wavBytes = (ms: number) => 44 + ((ms + RECORDING_SLACK_MS) / 1000) * SAMPLE_RATE * 2 + 1024;
const MAX_AUDIO = wavBytes(MAX_RECORDING_MS);
const MAX_CHECK_AUDIO = wavBytes(MAX_CHECK_MS);

/** `/api` の入口。`admit` が通さないリクエストには、設定も帳面も触らせない。 */
export function createApp(admit: Admit): ExportedHandler<Env> {
  const respond = async (request: Request, env: Env): Promise<Response> => {
    const url = new URL(request.url);
    const refusal = await admit(request, env);
    if (refusal) return refusal;
    const found = matchRoute(url);
    if (!found) return refuse("notFound");
    const { handlers, params } = found;
    const handler = Object.hasOwn(handlers, request.method) ? handlers[request.method] : undefined;
    if (!handler) return new Response(null, { status: STATUS.methodNotAllowed, headers: { Allow: Object.keys(handlers).join(", ") } });
    // 書き換えるリクエストは、このアプリのページからだけ受ける。
    if (request.method !== "GET" && request.headers.get("Origin") !== url.origin) return refuse("foreignPage");
    const { timeZone, notebook: name } = readConfig(env);
    const notebook = env.NOTEBOOK.get(env.NOTEBOOK.idFromName(name));
    return handler({ request, notebook, today: dayAt(Date.now(), timeZone), params });
  };

  return {
    async fetch(request, env) {
      const response = await respond(request, env).catch(explainFailure);
      const fresh = new Response(response.body, response);
      for (const [name, value] of Object.entries(HEADERS)) fresh.headers.set(name, value);
      return fresh;
    },
    /** wrangler.jsonc の cron が 5 分ごとに起こす。今の日と時刻を決めて、帳面に通知を送らせる。 */
    async scheduled(controller, env) {
      const { timeZone, notebook: name } = readConfig(env);
      const { day, time } = clockAt(controller.scheduledTime, timeZone);
      await env.NOTEBOOK.get(env.NOTEBOOK.idFromName(name)).remind(day, time, Date.now());
    },
  };
}

function matchRoute(url: URL): { handlers: Readonly<Record<string, Handler>>; params: Call["params"] } | null {
  for (const [pattern, handlers] of ROUTES) {
    const match = pattern.exec(url);
    if (match) return { handlers, params: match.pathname.groups };
  }
  return null;
}

async function readBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new InvalidInput(`Keep the body under ${MAX_BODY} characters`);
  return readJson(text, "the body");
}

/** 日報の日。今日か、それより前の日だけを受ける。 */
function readReportDay(value: string, today: Day): Day {
  const day = parseDay(value);
  if (day === null) throw new InvalidInput("Write day as YYYY-MM-DD");
  if (day > today) throw new InvalidInput("Set day to today or an earlier day");
  return day;
}

function readJson(text: string, path: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new InvalidInput(`Send ${path} as JSON`);
  }
}

/** 録音の本文（audio/wav）を、`max` バイトまでだけ読む。 */
async function readAudio(request: Request, max: number): Promise<Uint8Array> {
  if (request.headers.get("Content-Type") !== "audio/wav") throw new InvalidInput("Send the recording as audio/wav");
  const tooLarge = () => new InvalidInput(`Keep the recording under ${max} bytes`);
  if (Number(request.headers.get("Content-Length") ?? 0) > max) throw tooLarge();
  const parts: Uint8Array[] = [];
  let length = 0;
  const reader = request.body?.getReader();
  for (let read = await reader?.read(); read && !read.done; read = await reader?.read()) {
    length += read.value.length;
    if (length > max) {
      await reader?.cancel();
      throw tooLarge();
    }
    parts.push(read.value);
  }
  const audio = new Uint8Array(length);
  parts.reduce((at, part) => (audio.set(part, at), at + part.length), 0);
  return audio;
}

function answer(outcome: Outcome): Response {
  return "view" in outcome ? Response.json(outcome.view) : refuse(outcome.refused);
}

/** 通話のまとめは、今日の値と、足したカードと飛ばしたカードの枚数を返す。 */
function answerCallNotes(outcome: CallNotesOutcome): Response {
  return "view" in outcome ? Response.json({ today: outcome.view, added: outcome.added, skipped: outcome.skipped }) : refuse(outcome.refused);
}

/** 録音は、文字にする仕事を並べたところで 202 で返す。 */
function answerRecording(outcome: RecordingOutcome): Response {
  return "view" in outcome ? Response.json(outcome.view, { status: 202 }) : refuse(outcome.refused);
}

/** 通して録ったカードの録音も、文字にする仕事を並べたところで 202 で返す。 */
function answerCheck(outcome: CardCheckOutcome): Response {
  return "view" in outcome ? Response.json(outcome.view, { status: 202 }) : refuse(outcome.refused);
}

/** 並べた仕事は 202 で返す。終わるのを待たない。 */
function answerJob(outcome: JobOutcome): Response {
  return "job" in outcome ? Response.json(outcome.job, { status: 202 }) : refuse(outcome.refused, outcome.problem);
}

/** 教材の候補を探し始めたら 202、探さなかったら今の候補を 200 で返す。 */
function answerMaterials(outcome: MaterialsOutcome): Response {
  if ("view" in outcome) return Response.json(outcome.view, { status: outcome.queued ? 202 : 200 });
  return "problem" in outcome ? refuse(outcome.refused, outcome.problem) : refuse(outcome.refused);
}

/** 試しの通知は、送れたかどうかを本文で返す。 */
function answerPush(outcome: TestPushOutcome): Response {
  return "result" in outcome ? Response.json(outcome) : refuse(outcome.refused);
}

function explainFailure(error: unknown): Response {
  if (error instanceof InvalidInput) return refuse("badRequest", error.message);
  console.error(`Couldn't answer the request: ${error}`);
  return error instanceof ConfigError ? refuse("misconfigured", error.message) : refuse("unavailable");
}
