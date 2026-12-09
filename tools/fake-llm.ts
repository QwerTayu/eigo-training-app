// 手元で、本物の LLM の代わりに決まったカードで答える偽の LLM を動かす。止めるまで動き続ける。
// 使い方: node tools/fake-llm.ts [--port 8788] [--delay <答えるまでのミリ秒>]
// アプリは、別のターミナルで npm run dev -- --var ANTHROPIC_BASE_URL:http://127.0.0.1:8788 と動かす。
import { parseArgs } from "node:util";
import { startFakeLlm } from "../src/worker/testing/fake-llm.ts";

const { values } = parseArgs({
  options: { port: { type: "string", default: "8788" }, delay: { type: "string", default: "0" } },
});
const fake = await startFakeLlm({ port: Number(values.port), delayMs: Number(values.delay) });
console.log(`The fake LLM answers on ${fake.url} (POST /v1/messages and POST /api/chat).`);
console.log(`Start the app in another terminal: npm run dev -- --var ANTHROPIC_BASE_URL:${fake.url}`);

let seen = 0;
setInterval(() => {
  for (const { path, body } of fake.requests.slice(seen)) console.log(`${new Date().toISOString()} ${path} model=${String(body.model)}`);
  seen = fake.requests.length;
}, 500);
