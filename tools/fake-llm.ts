// 手元で、本物の LLM と whisper の代わりに、決まったカード・添削・文字起こしで答える偽物を動かす。止めるまで動き続ける。
// 使い方: node tools/fake-llm.ts [--port 8788] [--delay <答えるまでのミリ秒>]
// アプリは、別のターミナルで
// npm run dev -- --var ANTHROPIC_BASE_URL:http://127.0.0.1:8788 --var WHISPER_URL:http://127.0.0.1:8788 と動かす。
import { parseArgs } from "node:util";
import { startFakeLlm } from "../src/worker/testing/fake-llm.ts";

const { values } = parseArgs({
  options: { port: { type: "string", default: "8788" }, delay: { type: "string", default: "0" } },
});
const fake = await startFakeLlm({ port: Number(values.port), delayMs: Number(values.delay) });
console.log(`The fake LLM answers on ${fake.url} (POST /v1/messages, POST /api/chat, POST /whisper and the link checks on /link).`);
console.log(`Start the app in another terminal: npm run dev -- --var ANTHROPIC_BASE_URL:${fake.url} --var WHISPER_URL:${fake.url}`);

/** カードを頼んだ文の最後の JSON にある、もう一度言ってもらう言い回し。なければ空。 */
function reuseOf(body: Readonly<Record<string, unknown>>): unknown[] {
  const messages = Array.isArray(body.messages) ? (body.messages as { role?: unknown; content?: unknown }[]) : [];
  const user = String(messages.findLast(({ role }) => role === "user")?.content ?? "");
  try {
    const { reuse } = JSON.parse(user.split("\n\n").at(-1) ?? "") as { reuse?: unknown };
    return Array.isArray(reuse) ? reuse : [];
  } catch {
    return [];
  }
}

let seen = 0;
setInterval(() => {
  for (const { path, body } of fake.requests.slice(seen)) {
    const whisper = `audio=${String(body.audio).length} chars${body.initial_prompt === undefined ? "" : ` initial_prompt=${JSON.stringify(body.initial_prompt)}`}`;
    const reuse = path === "/whisper" ? [] : reuseOf(body);
    const link = new URLSearchParams(path.split("?")[1] ?? "").get("url");
    const what = path === "/whisper" ? whisper : path.startsWith("/link?") ? `url=${link}` : `model=${String(body.model)}`;
    console.log(`${new Date().toISOString()} ${path.split("?")[0]} ${what}${reuse.length === 0 ? "" : ` reuse=${JSON.stringify(reuse)}`}`);
  }
  seen = fake.requests.length;
}, 500);
