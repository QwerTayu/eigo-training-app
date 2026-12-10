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
console.log(`The fake LLM answers on ${fake.url} (POST /v1/messages, POST /api/chat and POST /whisper).`);
console.log(`Start the app in another terminal: npm run dev -- --var ANTHROPIC_BASE_URL:${fake.url} --var WHISPER_URL:${fake.url}`);

let seen = 0;
setInterval(() => {
  for (const { path, body } of fake.requests.slice(seen)) {
    const whisper = `audio=${String(body.audio).length} chars${body.initial_prompt === undefined ? "" : ` initial_prompt=${JSON.stringify(body.initial_prompt)}`}`;
    console.log(`${new Date().toISOString()} ${path} ${path === "/whisper" ? whisper : `model=${String(body.model)}`}`);
  }
  seen = fake.requests.length;
}, 500);
