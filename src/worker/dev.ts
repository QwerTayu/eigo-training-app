// 手元で動かすときだけの入口。`npm run dev` が使い、本番の設定（wrangler.jsonc の main）からは読まない。
// Access を通らない代わりに、手元のマシンのブラウザで、この入口から開いたページだけを通す。
import { type Admit, createApp, refuse } from "./app.ts";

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

export { Notebook } from "./notebook.ts";
export default createApp(admitLocal);
