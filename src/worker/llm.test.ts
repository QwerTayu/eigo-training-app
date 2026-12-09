// LLM への頼み方と、答えの受け取り方を、偽の HTTP の口で確かめる。本物の LLM には送らない。
import { describe, expect, test } from "vitest";
import { ConfigError } from "./config.ts";
import { JobFailure } from "./job-failure.ts";
import { claude, connect, type LlmRequest, type Send } from "./llm.ts";

const REQUEST: LlmRequest = {
  system: "You write cards.",
  user: "Write 2 cards.",
  schema: { type: "object", properties: { cards: { type: "array" } }, required: ["cards"], additionalProperties: false },
};

interface Sent {
  readonly url: string;
  readonly method: string | undefined;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
}

/** 送られたものを書き留め、決めた答えを返す口。 */
function fakeSend(answer: () => Response | Promise<Response>): { send: Send; sent: Sent[] } {
  const sent: Sent[] = [];
  const send: Send = async (url, init) => {
    sent.push({
      url,
      method: init.method,
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
    });
    return answer();
  };
  return { send, sent };
}

const claudeAnswer = (fields: Record<string, unknown>) =>
  Response.json({ type: "message", role: "assistant", stop_reason: "end_turn", content: [], ...fields });

const claudeConfig = { apiKey: "test-key", baseUrl: "http://127.0.0.1:9", model: "claude-test-model" };

async function failureOf(promise: Promise<unknown>): Promise<JobFailure> {
  const error = await promise.then(
    () => expect.unreachable("it should fail"),
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(JobFailure);
  return error as JobFailure;
}

describe("claude", () => {
  test("Messages API に、鍵・版・モデル・形を縛る schema を付けて送り、text の答えをつなげて返す", async () => {
    const { send, sent } = fakeSend(() =>
      claudeAnswer({
        content: [
          { type: "thinking", thinking: "" },
          { type: "text", text: '{"cards":' },
          { type: "text", text: "[]}" },
        ],
      }),
    );
    expect(await claude(claudeConfig, send).complete(REQUEST)).toBe('{"cards":[]}');
    expect(sent).toEqual([
      {
        url: "http://127.0.0.1:9/v1/messages",
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "test-key", "anthropic-version": "2026-10-21" },
        body: {
          model: "claude-test-model",
          max_tokens: 16000,
          system: "You write cards.",
          messages: [{ role: "user", content: "Write 2 cards." }],
          output_config: { effort: "low", format: { type: "json_schema", schema: REQUEST.schema } },
        },
      },
    ]);
  });

  test("断られた答え、途中で切れた答え、text のない答えは失敗にする", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber" } }, "refused"],
      [{ stop_reason: "max_tokens", content: [{ type: "text", text: '{"cards":[' }] }, "badOutput"],
      [{ content: [{ type: "thinking", thinking: "" }] }, "badOutput"],
      [{ content: "not a list" }, "badOutput"],
    ];
    for (const [fields, reason] of cases) {
      const failure = await failureOf(claude(claudeConfig, fakeSend(() => claudeAnswer(fields)).send).complete(REQUEST));
      expect(failure.reason, JSON.stringify(fields)).toBe(reason);
    }
  });

  test("鍵を断られたら misconfigured、ほかのエラーは providerError。わけの名前だけを残す", async () => {
    const error = (status: number, type: string) =>
      Response.json({ type: "error", error: { type, message: "details that are not kept" } }, { status });
    const rejected = await failureOf(claude(claudeConfig, fakeSend(() => error(401, "authentication_error")).send).complete(REQUEST));
    expect([rejected.reason, rejected.message]).toEqual(["misconfigured", "HTTP 401 authentication_error"]);
    const overloaded = await failureOf(claude(claudeConfig, fakeSend(() => error(529, "overloaded_error")).send).complete(REQUEST));
    expect([overloaded.reason, overloaded.message]).toEqual(["providerError", "HTTP 529 overloaded_error"]);
    const html = await failureOf(claude(claudeConfig, fakeSend(() => new Response("<html>", { status: 502 })).send).complete(REQUEST));
    expect([html.reason, html.message]).toEqual(["providerError", "HTTP 502"]);
  });

  test("つながらないときと、答えが JSON でないときも、投げずに JobFailure にする", async () => {
    const offline = await failureOf(
      claude(claudeConfig, async () => {
        throw new TypeError("fetch failed");
      }).complete(REQUEST),
    );
    expect(offline.reason).toBe("unreachable");
    const notJson = await failureOf(claude(claudeConfig, fakeSend(() => new Response("ok")).send).complete(REQUEST));
    expect(notJson.reason).toBe("providerError");
  });
});

describe("connect", () => {
  const qwenEnv = { QWEN_URL: "http://198.51.100.7:11434", QWEN_MODEL: "qwen-test:8b" };

  test("Qwen には MESH バインディングを通して、Ollama の /api/chat に送る", async () => {
    const mesh = fakeSend(() =>
      Response.json({ model: "qwen-test:8b", message: { role: "assistant", content: '{"cards":[]}' }, done: true, done_reason: "stop" }),
    );
    const llm = connect("qwen", { ...qwenEnv, MESH: { fetch: (url, init) => mesh.send(url, init ?? {}) } });
    expect(await llm.complete(REQUEST)).toBe('{"cards":[]}');
    expect(mesh.sent).toEqual([
      {
        url: "http://198.51.100.7:11434/api/chat",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: {
          model: "qwen-test:8b",
          stream: false,
          format: REQUEST.schema,
          messages: [
            { role: "system", content: "You write cards." },
            { role: "user", content: "Write 2 cards." },
          ],
        },
      },
    ]);
  });

  test("Qwen の答えが切れたり空だったりすれば badOutput、Ollama のエラーは文を残して providerError", async () => {
    const answer = (body: unknown, status = 200) => {
      const mesh = fakeSend(() => Response.json(body, { status }));
      return connect("qwen", { ...qwenEnv, MESH: { fetch: (url, init) => mesh.send(url, init ?? {}) } }).complete(REQUEST);
    };
    expect((await failureOf(answer({ message: { content: '{"cards":[' }, done: true, done_reason: "length" }))).reason).toBe(
      "badOutput",
    );
    expect((await failureOf(answer({ message: { content: "" }, done: true }))).reason).toBe("badOutput");
    const missing = await failureOf(answer({ error: "model 'qwen-test:8b' not found" }, 404));
    expect([missing.reason, missing.message]).toEqual(["providerError", "HTTP 404 model 'qwen-test:8b' not found"]);
  });

  test("鍵、MESH、Qwen の vars がなければ ConfigError。送る前に止める", () => {
    expect(() => connect("claude", { CLAUDE_MODEL: "claude-test-model" })).toThrow(ConfigError);
    expect(() => connect("qwen", qwenEnv)).toThrow(/MESH/);
    expect(() => connect("qwen", { QWEN_MODEL: "qwen-test:8b", MESH: { fetch: () => expect.unreachable() } })).toThrow(ConfigError);
  });
});
