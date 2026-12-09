// 文を作る LLM。どの LLM にも同じ形で頼み、答えは JSON の文字列で受け取る。
// LLM の答えは外から来たものとして扱う。形を確かめて型に直すのは、頼んだ側（card-writer.ts）。
import type { JobErrorReason } from "../domain/jobs.ts";
import type { ProviderName } from "../domain/settings.ts";
import { type ClaudeConfig, ConfigError, type QwenConfig, readClaudeConfig, readQwenConfig } from "./config.ts";

/** HTTP の口。Claude には Worker の fetch、Qwen には Workers VPC の MESH バインディングの fetch を渡す。 */
export type Send = (url: string, init: RequestInit) => Promise<Response>;

export type JsonSchema = Readonly<Record<string, unknown>>;

/** LLM に頼むこと。答えは `schema` に合う JSON で返すよう頼む。 */
export interface LlmRequest {
  readonly system: string;
  readonly user: string;
  readonly schema: JsonSchema;
}

export interface Llm {
  /** 答えの JSON の文字列。うまくいかなければ LlmFailure を投げる。 */
  complete(request: LlmRequest): Promise<string>;
}

/** 頼んだのに答えを得られなかったわけ。`message` は仕事の失敗の `detail` にそのまま入る。 */
export class LlmFailure extends Error {
  override readonly name = "LlmFailure";
  readonly reason: JobErrorReason;

  constructor(reason: JobErrorReason, detail: string) {
    super(detail);
    this.reason = reason;
  }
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
    async complete({ system, user, schema }) {
      const body = await post(
        send,
        `${baseUrl}/v1/messages`,
        { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
        {
          model,
          max_tokens: MAX_TOKENS,
          system,
          messages: [{ role: "user", content: user }],
          output_config: { effort: "low", format: { type: "json_schema", schema } },
        },
      );
      return claudeText(body);
    },
  };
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
    throw new LlmFailure("unreachable", timedOut ? `No answer in ${LLM_TIMEOUT_MS / 1000} s` : "Couldn't connect");
  } finally {
    clearTimeout(timer);
  }
  const json = parseJson(text);
  if (status < 200 || status > 299) {
    // 鍵を断られたのは、設定の間違い。
    throw new LlmFailure(status === 401 || status === 403 ? "misconfigured" : "providerError", `HTTP ${status}${errorOf(json)}`);
  }
  if (!isRecord(json)) throw new LlmFailure("providerError", "The answer was not a JSON object");
  return json;
}

function claudeText({ stop_reason: stop, stop_details: details, content }: Readonly<Record<string, unknown>>): string {
  if (stop === "refusal") {
    const category = isRecord(details) && typeof details.category === "string" ? ` (${details.category})` : "";
    throw new LlmFailure("refused", `Claude declined${category}`);
  }
  if (stop === "max_tokens") throw new LlmFailure("badOutput", "The answer was cut off at max_tokens");
  const text = Array.isArray(content)
    ? content.flatMap((block: unknown) => (isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : []))
    : [];
  if (text.length === 0) throw new LlmFailure("badOutput", "The answer had no text");
  return text.join("");
}

function ollamaText({ message, done_reason: reason }: Readonly<Record<string, unknown>>): string {
  if (reason === "length") throw new LlmFailure("badOutput", "The answer was cut off at the length limit");
  if (!isRecord(message) || typeof message.content !== "string" || message.content === "") {
    throw new LlmFailure("badOutput", "The answer had no message");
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
