// 手元で動かすときだけの入口。`npm run dev` が使い、本番の設定（wrangler.jsonc の main）からは読まない。
// Access を通らない代わりに、手元のマシンのブラウザで、この入口から開いたページだけを通す。
import type { ProviderName } from "../domain/settings.ts";
import { type Admit, createApp, refuse } from "./app.ts";
import { readClaudeModel, readQwenConfig } from "./config.ts";
import { claude, claudeSearch, type Llm, qwen, type Send, type WebSearch } from "./llm.ts";
import { Notebook as DeployedNotebook } from "./notebook.ts";
import { flux, type Painter } from "./painter.ts";
import { type Transcriber, whisper } from "./transcriber.ts";

const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1"]);
const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1"]);

/**
 * `request.url` と Host だけでは決められない。手元で Worker を動かす miniflare は、頼む側が MF-Original-URL を
 * 付けると、どちらもそのとおりに書き換える。ページを見分けるのは、ページの JavaScript から変えられない
 * Origin と Sec-Fetch-Site で、127.0.0.1 に向けた別の名前の http のページには、ブラウザが Sec-Fetch-Site を付けない。
 *
 * ブラウザでないものは、どのヘッダーも好きに付けられる。CF-Connecting-IP も、なければ miniflare が相手のアドレスを
 * 入れるだけなので、外から届いたときに断れるのは、これを偽らない相手まで。外に出さない守りは、127.0.0.1 だけで待つこと。
 */
const admitLocal: Admit = async ({ url, headers }) => {
  const { hostname, origin } = new URL(url);
  const local = LOOPBACK_NAMES.has(hostname) && LOOPBACK_ADDRESSES.has(headers.get("CF-Connecting-IP") ?? "");
  const from = headers.get("Origin");
  // ブラウザは、同じ origin への GET には Origin を付けない。
  const ours = from === null ? headers.get("Sec-Fetch-Site") === "same-origin" : from === origin;
  return local && ours ? null : refuse("foreignPage");
};

const send: Send = (url, init) => fetch(url, init);

/**
 * 手元の帳面。`npm run fake-llm` の偽の LLM と偽の whisper に送れるようにする。
 * - vars の ANTHROPIC_BASE_URL が手元の http の URL なら、Claude への頼みをそこに送る。鍵は送らない。
 * - QWEN_URL が手元の URL なら、MESH を通さずに直に送る（手元では VPC のバインディングが動かない）。
 * - WHISPER_URL が手元の URL なら、録音の文字起こしを、その `/whisper` に送る（手元では AI のバインディングが動かない）。
 *   絵を描く FLUX も、その `/paint` に送る。
 * - ANTHROPIC_BASE_URL が手元の URL なら、教材の候補の Web 検索もそこに送り、候補のリンクの確かめ（YouTube の oEmbed とほかのサイト）も、
 *   その `/link?url=<確かめる URL>` に送る。偽の LLM の作った候補のリンクを、本物の YouTube やサイトに聞きに行かない。
 *   通知も、本物の push サービスではなく、その `/push?endpoint=<送り先>` に送る。
 * どれでもなければ、本番と同じにつなぐ。
 */
export class Notebook extends DeployedNotebook {
  protected override llmFor(provider: ProviderName): Llm {
    const { env } = this;
    const fakeClaude = loopbackOrigin(env.ANTHROPIC_BASE_URL);
    if (provider === "claude" && fakeClaude) return claude({ apiKey: "fake-llm", baseUrl: fakeClaude, model: readClaudeModel(env) }, send);
    if (provider === "qwen" && loopbackOrigin(env.QWEN_URL)) return qwen(readQwenConfig(env), send);
    return super.llmFor(provider);
  }

  protected override webSearch(): WebSearch {
    const fake = loopbackOrigin(this.env.ANTHROPIC_BASE_URL);
    return fake ? claudeSearch({ apiKey: "fake-llm", baseUrl: fake, model: readClaudeModel(this.env) }, send) : super.webSearch();
  }

  protected override linkFetcher(): Send {
    const fake = loopbackOrigin(this.env.ANTHROPIC_BASE_URL);
    return fake ? (url, init) => fetch(`${fake}/link?${new URLSearchParams({ url })}`, init) : super.linkFetcher();
  }

  protected override pushFetcher(): typeof fetch {
    const fake = loopbackOrigin(this.env.ANTHROPIC_BASE_URL);
    return fake
      ? (input, init) => fetch(`${fake}/push?${new URLSearchParams({ endpoint: String(input) })}`, init)
      : super.pushFetcher();
  }

  protected override painter(): Painter {
    const fake = loopbackOrigin(this.env.WHISPER_URL);
    return fake ? flux(overHttp(`${fake}/paint`)) : super.painter();
  }

  protected override transcriber(): Transcriber {
    const fake = loopbackOrigin(this.env.WHISPER_URL);
    return fake ? whisper(overHttp(`${fake}/whisper`)) : super.transcriber();
  }
}

/** whisper や FLUX に渡すものを JSON で POST し、答えの JSON を返す。Workers AI のバインディングの代わり。 */
function overHttp<Input>(url: string): (input: Input) => Promise<unknown> {
  return async (input) => {
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };
}

/** 手元の http の URL なら、その origin。 */
function loopbackOrigin(value: unknown): string | null {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === "http:" && LOOPBACK_NAMES.has(url.hostname) && url.pathname === "/" ? url.origin : null;
}

export default createApp(admitLocal);
