// 文を作る LLM。どの LLM にも同じ形で頼み、答えは JSON の文字列で受け取る。
// LLM の答えは外から来たものとして扱う。形を確かめて型に直すのは、頼んだ側（card-writer.ts）。
import type { ProviderName } from "../domain/settings.ts";
import { type ClaudeConfig, ConfigError, type QwenConfig, readClaudeConfig, readQwenConfig } from "./config.ts";
import { JobFailure } from "./job-failure.ts";

/** HTTP の口。Claude には Worker の fetch、Qwen には Workers VPC の MESH バインディングの fetch を渡す。 */
export type Send = (url: string, init: RequestInit) => Promise<Response>;

export type JsonSchema = Readonly<Record<string, unknown>>;

/** LLM に頼むこと。答えは `schema` に合う JSON で返すよう頼む。 */
export interface LlmRequest {
  readonly system: string;
  readonly user: string;
  readonly schema: JsonSchema;
  /** 一緒に見せる絵。絵を見られるのは Claude だけなので、絵のある頼みは Claude に送る。 */
  readonly image?: { readonly mediaType: "image/jpeg" | "image/png"; readonly base64: string };
}

export interface Llm {
  /** 答えの JSON の文字列。うまくいかなければ JobFailure を投げる。 */
  complete(request: LlmRequest): Promise<string>;
}

/** Web で調べてもらう頼み。答えの形は縛らず、調べたことを文で書いてもらう。`maxUses` は検索の回数の上限。 */
export interface SearchRequest {
  readonly system: string;
  readonly user: string;
  readonly maxUses: number;
}

/** 検索で見つかったページ。 */
export interface SearchResult {
  readonly url: string;
  readonly title: string;
}

/** 調べた結果。`text` は Claude の書いた文、`results` は検索で見つかったページ、`searches` は検索した回数。 */
export interface SearchNotes {
  readonly text: string;
  readonly results: readonly SearchResult[];
  readonly searches: number;
}

/** Web で調べる LLM。Claude だけができる。 */
export interface WebSearch {
  /** うまくいかなければ JobFailure を投げる。 */
  search(request: SearchRequest): Promise<SearchNotes>;
}

/** LLM につなぐための vars・secret・バインディング。 */
export interface LlmEnv {
  readonly ANTHROPIC_API_KEY?: unknown;
  readonly CLAUDE_MODEL?: unknown;
  readonly QWEN_URL?: unknown;
  readonly QWEN_MODEL?: unknown;
  /** Workers VPC の、Cloudflare Mesh の網へのバインディング。http の絶対 URL を fetch できる。 */
  readonly MESH?: { fetch(url: string, init?: RequestInit): Promise<Response> };
}

/** 本番の入口がつなぐ LLM。Claude は Anthropic の API へ、Qwen は MESH を通って Ollama へ送る。設定が足りなければ ConfigError。 */
export function connect(provider: ProviderName, env: LlmEnv): Llm {
  switch (provider) {
    case "claude":
      return claude(readClaudeConfig(env), (url, init) => fetch(url, init));
    case "qwen": {
      const config = readQwenConfig(env);
      const { MESH: mesh } = env;
      if (!mesh) throw new ConfigError("Add the MESH VPC network binding to reach Qwen");
      return qwen(config, (url, init) => mesh.fetch(url, init));
    }
  }
}

/** 答えを待つ上限。Qwen は 300 トークンに 1 分ほどかかる。止まった仕事と見る RUNNING_TIMEOUT_MS より短くする。 */
export const LLM_TIMEOUT_MS = 5 * 60_000;
const ANTHROPIC_VERSION = "2026-10-21";
const MAX_TOKENS = 16_000;

/** Anthropic の Messages API。答えの形は structured outputs で縛り、考える量は low にする。 */
export function claude({ apiKey, baseUrl, model }: ClaudeConfig, send: Send): Llm {
  return {
    async complete({ system, user, schema, image }) {
      const content =
        image === undefined
          ? user
          : [
              { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } },
              { type: "text", text: user },
            ];
      const body = await post(
        send,
        `${baseUrl}/v1/messages`,
        { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
        {
          model,
          max_tokens: MAX_TOKENS,
          system,
          messages: [{ role: "user", content }],
          output_config: { effort: "low", format: { type: "json_schema", schema } },
        },
      );
      return claudeText(body);
    },
  };
}

/**
 * Anthropic の web search の道具。版は、Haiku 5.5 を含め、どのモデルでも使える基本のもの（web_search_20250305）にする。
 * Claude が直に検索し、dynamic filtering のコード実行は使わない。
 */
const WEB_SEARCH_TOOL = "web_search_20250305";
/** 長い検索で止まった（pause_turn）答えを、続けて頼む回数の上限。 */
const MAX_CONTINUATIONS = 2;

/**
 * Messages API に web search の道具を付けて調べてもらう。考える量は medium にする。
 * 止まった答えは、それまでの答えをそのまま付けて続きを頼む。検索の回数の上限は、続きの頼みもまとめて数えられる。
 */
export function claudeSearch({ apiKey, baseUrl, model }: ClaudeConfig, send: Send): WebSearch {
  return {
    async search({ system, user, maxUses }) {
      const messages: unknown[] = [{ role: "user", content: user }];
      const text: string[] = [];
      const results: SearchResult[] = [];
      let searches = 0;
      for (let continued = 0; ; continued++) {
        const body = await post(
          send,
          `${baseUrl}/v1/messages`,
          { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
          {
            model,
            max_tokens: MAX_TOKENS,
            system,
            messages,
            tools: [{ type: WEB_SEARCH_TOOL, name: "web_search", max_uses: maxUses }],
            output_config: { effort: "medium" },
          },
        );
        checkClaudeStop(body);
        const content: unknown[] = Array.isArray(body.content) ? body.content : [];
        for (const block of content) {
          if (!isRecord(block)) continue;
          if (block.type === "text" && typeof block.text === "string") text.push(block.text);
          // 検索の失敗は、content が並びでなく、error_code を持つ 1 つの値で届く。
          if (block.type === "web_search_tool_result" && Array.isArray(block.content)) results.push(...searchResults(block.content));
        }
        searches += searchCount(body.usage);
        if (body.stop_reason !== "pause_turn") break;
        if (continued >= MAX_CONTINUATIONS) throw new JobFailure("badOutput", `The search paused more than ${MAX_CONTINUATIONS} times`);
        messages.push({ role: "assistant", content });
      }
      if (text.join("").trim() === "") throw new JobFailure("badOutput", "The search answer had no text");
      return { text: text.join(""), results, searches };
    },
  };
}

function searchResults(content: readonly unknown[]): SearchResult[] {
  return content.flatMap((result) =>
    isRecord(result) && typeof result.url === "string" && typeof result.title === "string" ? [{ url: result.url, title: result.title }] : [],
  );
}

/** 答えの usage にある、検索した回数。 */
function searchCount(usage: unknown): number {
  const tools = isRecord(usage) ? usage.server_tool_use : undefined;
  const count = isRecord(tools) ? tools.web_search_requests : undefined;
  return typeof count === "number" && Number.isInteger(count) && count >= 0 ? count : 0;
}

/** Ollama の `/api/chat`。答えの形は `format` に JSON Schema を渡して縛る。 */
export function qwen({ url, model }: QwenConfig, send: Send): Llm {
  return {
    async complete({ system, user, schema }) {
      const body = await post(
        send,
        `${url}/api/chat`,
        {},
        {
          model,
          stream: false,
          format: schema,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        },
      );
      return ollamaText(body);
    },
  };
}

async function post(send: Send, url: string, headers: Record<string, string>, body: unknown): Promise<Readonly<Record<string, unknown>>> {
  let text: string;
  let status: number;
  // AbortSignal.timeout() は使わない。答えが来たあとも時計が残り、帳面がその間ずっと起きたままになる。
  const deadline = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    deadline.abort();
  }, LLM_TIMEOUT_MS);
  try {
    const response = await send(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: deadline.signal,
    });
    status = response.status;
    text = await response.text();
  } catch {
    throw new JobFailure("unreachable", timedOut ? `No answer in ${LLM_TIMEOUT_MS / 1000} s` : "Couldn't connect");
  } finally {
    clearTimeout(timer);
  }
  const json = parseJson(text);
  if (status < 200 || status > 299) {
    // 鍵を断られたのは、設定の間違い。
    throw new JobFailure(status === 401 || status === 403 ? "misconfigured" : "providerError", `HTTP ${status}${errorOf(json)}`);
  }
  if (!isRecord(json)) throw new JobFailure("providerError", "The answer was not a JSON object");
  return json;
}

/** 断った答えと、max_tokens で切れた答えを JobFailure にする。 */
function checkClaudeStop({ stop_reason: stop, stop_details: details }: Readonly<Record<string, unknown>>): void {
  if (stop === "refusal") {
    const category = isRecord(details) && typeof details.category === "string" ? ` (${details.category})` : "";
    throw new JobFailure("refused", `Claude declined${category}`);
  }
  if (stop === "max_tokens") throw new JobFailure("badOutput", "The answer was cut off at max_tokens");
}

function claudeText(body: Readonly<Record<string, unknown>>): string {
  checkClaudeStop(body);
  const { content } = body;
  const text = Array.isArray(content)
    ? content.flatMap((block: unknown) => (isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : []))
    : [];
  if (text.length === 0) throw new JobFailure("badOutput", "The answer had no text");
  return text.join("");
}

function ollamaText({ message, done_reason: reason }: Readonly<Record<string, unknown>>): string {
  if (reason === "length") throw new JobFailure("badOutput", "The answer was cut off at the length limit");
  if (!isRecord(message) || typeof message.content !== "string" || message.content === "") {
    throw new JobFailure("badOutput", "The answer had no message");
  }
  return message.content;
}

/** エラーの答えから、わけの名前だけを取る。Anthropic は `error.type`、Ollama は `error` の文。 */
function errorOf(json: unknown): string {
  if (!isRecord(json)) return "";
  const { error } = json;
  if (isRecord(error) && typeof error.type === "string") return ` ${error.type}`;
  if (typeof error === "string") return ` ${error.slice(0, 120)}`;
  return "";
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
