// 手元とテストで使う、偽の LLM と偽の whisper。本物の LLM と Workers AI には、どこにも送らない。127.0.0.1 だけで待つ。
// - Anthropic の POST /v1/messages と Ollama の POST /api/chat に、決まったカードか、決まった添削で答える。
// - POST /whisper に、Workers AI の whisper と同じ形で答える。音の大きいところに、決まった文の語を並べる。
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { CARDS_PER_BATCH, type CardDraft } from "../../domain/cards.ts";
import type { Feedback } from "../../domain/recordings.ts";
import { DEFAULT_SETTINGS } from "../../domain/settings.ts";
import { parseWav } from "../../domain/wav.ts";

/** 決まった答えの代わりに、次の 1 回だけ返すもの。whisper の 2 つは次の whisper に、ほかは次の LLM への頼みに使う。 */
export type FakeAnswer =
  /** LLM の答えの文（Claude は text のブロック、Ollama は message.content）。 */
  | { readonly kind: "text"; readonly text: string }
  /** HTTP のエラー。 */
  | { readonly kind: "status"; readonly status: number; readonly body: unknown }
  /** Claude が断った答え。 */
  | { readonly kind: "refusal" }
  /** `until` が済むまで待ってから、決まったカードで答える。仕事が動いている間を確かめるため。 */
  | { readonly kind: "hold"; readonly until: Promise<void> }
  /** whisper の答えそのもの。 */
  | { readonly kind: "whisper"; readonly output: unknown }
  /** whisper の HTTP のエラー。 */
  | { readonly kind: "whisperStatus"; readonly status: number };

export interface FakeRequest {
  readonly path: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: Readonly<Record<string, unknown>>;
}

export interface FakeLlm {
  /** `http://127.0.0.1:<port>`。 */
  readonly url: string;
  /** 届いた頼み。新しいものが後ろ。 */
  readonly requests: FakeRequest[];
  /** 次の頼みから順に返す答え。使い切ると、決まった答えに戻る。 */
  queue(...answers: FakeAnswer[]): void;
  close(): Promise<void>;
}

/** 見本の場面ごとに 4 組。どれも誰のものでもない文。 */
const BANK: Readonly<Record<string, readonly (readonly [ja: string, en: string])[]>> = {
  職場で進み具合を報告する: [
    ["資料の下書きは、今日中に送ります。", "I'll send you the first draft by the end of today."],
    ["テストはほぼ終わって、残りは 2 件です。", "Testing is almost done. There are just two cases left."],
    ["思ったより時間がかかっていて、少し手伝ってほしいです。", "It's taking longer than I expected. Could I get some help?"],
    ["昨日の問題は直りました。", "The problem from yesterday is fixed now."],
  ],
  上司に相談する: [
    ["少しだけお時間いいですか。", "Do you have a minute? I'd like to ask you something."],
    ["どちらを先にやるべきか、迷っています。", "I'm not sure which one I should do first."],
    ["締め切りを少し延ばしてもらうことはできますか。", "Would it be possible to push the deadline back a little?"],
    ["進め方について、意見をもらえますか。", "Could I get your thoughts on how to approach this?"],
  ],
  会議で意見を言う: [
    ["その案には賛成ですが、費用が気になります。", "I agree with the idea, but I'm a bit worried about the cost."],
    ["少し違う見方をしてもいいですか。", "Can I offer a slightly different view?"],
    ["まず小さく試してみるのはどうでしょう。", "How about we try it on a small scale first?"],
    ["つまり、来週までに決める必要があるということですね。", "So basically, we need to decide by next week, right?"],
  ],
  店で頼む: [
    ["これの小さいサイズはありますか。", "Do you have this in a smaller size?"],
    ["持ち帰りでお願いします。", "Can I get this to go, please?"],
    ["カードで払えますか。", "Can I pay by card?"],
    ["おすすめはどれですか。", "Which one would you recommend?"],
  ],
  道や交通で困る: [
    ["この電車は空港に行きますか。", "Does this train go to the airport?"],
    ["ここでの乗り換えの仕方がわかりません。", "I'm not sure how to make the transfer here."],
    ["バスがまだ来ないんですが、遅れているんでしょうか。", "The bus hasn't come yet. Do you know if it's running late?"],
    ["駅までの道を教えてもらえますか。", "Could you tell me how to get to the station?"],
  ],
  住まいのトラブルを伝える: [
    ["お湯が出なくなってしまいました。", "The hot water stopped working."],
    ["上の階の音が、夜遅くまでうるさいです。", "The noise from upstairs goes on late into the night."],
    ["鍵が回らなくて、部屋に入れません。", "The key won't turn, so I can't get into my room."],
    ["修理の人は、いつ来られますか。", "When can someone come to fix it?"],
  ],
  雑談で自分のことを話す: [
    ["週末は、たいてい近所を走っています。", "On weekends I usually go for a run around my neighborhood."],
    ["ここに来て、まだ 3 か月くらいです。", "I've only been here for about three months."],
    ["最近、自分で料理を始めました。", "I've recently started cooking for myself."],
    ["前は、もっと寒いところに住んでいました。", "I used to live somewhere much colder."],
  ],
};

/** 偽の whisper が、音の大きいところに順に並べる文。間違いをいくつか含む、誰のものでもない話。 */
export const FAKE_SPEECH =
  "Last weekend I go to the park with my friend. We played the badminton and eat lunch under a big tree. It was very fun day and I want to go again.";

/** 偽の LLM が返す添削。FAKE_SPEECH の間違いを直す。 */
export const FAKE_FEEDBACK: Feedback = {
  rewrite:
    "Last weekend I went to the park with a friend. We played badminton and had lunch under a big tree. It was a really fun day, and I'd love to go again.",
  mistakes: [
    { said: "I go to the park", better: "I went to the park", why: "先週末のことなので、過去形の went にする。" },
    { said: "played the badminton", better: "played badminton", why: "スポーツの名前には the を付けない。" },
    { said: "eat lunch", better: "ate lunch", why: "played と同じく過去のことなので、ate にする。" },
    { said: "It was very fun day", better: "It was a really fun day", why: "数えられる day には a が要る。" },
  ],
  phrases: [
    { en: "We ended up staying until sunset.", ja: "思ったより長くいたことを言うときに使う。" },
    { en: "It was a nice change of pace.", ja: "いつもと違って気分転換になった、という意味。" },
  ],
};

/** 場面を順に回して並べる。1 回分の CARDS_PER_BATCH 枚で、どの場面も出る。 */
const ROUND_ROBIN: readonly CardDraft[] = [0, 1, 2, 3].flatMap((i) =>
  DEFAULT_SETTINGS.scenes.flatMap((scene) => {
    const pair = BANK[scene]?.[i];
    return pair ? [{ scene, ja: pair[0], en: pair[1] }] : [];
  }),
);

export async function startFakeLlm({ port = 0, delayMs = 0 }: { port?: number; delayMs?: number } = {}): Promise<FakeLlm> {
  const requests: FakeRequest[] = [];
  const forLlm: FakeAnswer[] = [];
  const forWhisper: FakeAnswer[] = [];
  let cursor = 0;

  /** 決まったカードを、前の続きから頼まれた数だけ。一回りすると、同じ英文がまた出る。 */
  const nextCards = (scenes: readonly string[]): CardDraft[] =>
    Array.from({ length: CARDS_PER_BATCH }, (_, i) => {
      const card = ROUND_ROBIN[cursor++ % ROUND_ROBIN.length] ?? ROUND_ROBIN[0];
      if (!card) throw new Error("The fake has no cards");
      return scenes.includes(card.scene) ? card : { ...card, scene: scenes[i % scenes.length] ?? card.scene };
    });

  const server = createServer(async (incoming, outgoing) => {
    const body = await readJson(incoming);
    const path = incoming.url ?? "";
    requests.push({ path, headers: incoming.headers, body });
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const reply = (status: number, value: unknown) => {
      outgoing.writeHead(status, { "content-type": "application/json" });
      outgoing.end(JSON.stringify(value));
    };
    const answer = (path === "/whisper" ? forWhisper : forLlm).shift();
    if (answer?.kind === "hold") await answer.until;
    if (answer?.kind === "status") return reply(answer.status, answer.body);
    if (incoming.method === "POST" && path === "/whisper") {
      if (answer?.kind === "whisper") return reply(200, answer.output);
      if (answer?.kind === "whisperStatus") return reply(answer.status, { error: "fake" });
      try {
        return reply(200, transcribe(body));
      } catch {
        return reply(400, { error: "The audio was not a 16 kHz mono WAV" });
      }
    }
    const text = () => {
      if (answer?.kind === "text") return answer.text;
      return isCorrection(body) ? JSON.stringify(FAKE_FEEDBACK) : JSON.stringify({ cards: nextCards(scenesOf(body)) });
    };
    const model = typeof body.model === "string" ? body.model : "fake";
    if (incoming.method === "POST" && path === "/v1/messages") {
      if (answer?.kind === "refusal") {
        return reply(200, { type: "message", role: "assistant", model, content: [], stop_reason: "refusal", stop_details: { type: "refusal", category: null } });
      }
      return reply(200, { type: "message", role: "assistant", model, content: [{ type: "text", text: text() }], stop_reason: "end_turn" });
    }
    if (incoming.method === "POST" && path === "/api/chat") {
      return reply(200, { model, message: { role: "assistant", content: text() }, done: true, done_reason: "stop" });
    }
    reply(404, { error: "not found" });
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const { port: bound } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${bound}`,
    requests,
    queue: (...answers) => {
      for (const answer of answers) (answer.kind === "whisper" || answer.kind === "whisperStatus" ? forWhisper : forLlm).push(answer);
    },
    close: () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

/** 頼みの JSON Schema。Claude は output_config.format.schema、Ollama は format にある。 */
function schemaOf(body: Readonly<Record<string, unknown>>): unknown {
  const outputConfig = body.output_config as { format?: { schema?: unknown } } | undefined;
  return outputConfig?.format?.schema ?? body.format;
}

/** 添削を頼まれたか。添削の Schema には rewrite がある。 */
function isCorrection(body: Readonly<Record<string, unknown>>): boolean {
  return (schemaOf(body) as { properties?: { rewrite?: unknown } } | undefined)?.properties?.rewrite !== undefined;
}

/** 頼みの JSON Schema にある、場面の一覧。 */
function scenesOf(body: Readonly<Record<string, unknown>>): string[] {
  const schema = schemaOf(body) as { properties?: { cards?: { items?: { properties?: { scene?: { enum?: unknown } } } } } } | undefined;
  const scenes = schema?.properties?.cards?.items?.properties?.scene?.enum;
  return Array.isArray(scenes) && scenes.length > 0 ? scenes.map(String) : [...DEFAULT_SETTINGS.scenes];
}

const FRAME_SECONDS = 0.02;
/** これより短い静かなところは、語と語のつなぎと見て、声の続きにする。 */
const BRIDGE_SECONDS = 0.3;
/** 声の続いたところに、1 秒あたりこれだけの語を並べる。 */
const WORDS_PER_SECOND = 2.5;

/**
 * whisper の代わりに、送られた WAV の音の大きいところを探し、FAKE_SPEECH の語を時刻付きで並べる。
 * 音のないところには語を置かないので、録音の沈黙は、語と語の間の空きとして出る。
 */
function transcribe(body: Readonly<Record<string, unknown>>): unknown {
  const { samples, sampleRate } = parseWav(Buffer.from(String(body.audio), "base64"));
  const frame = Math.round(FRAME_SECONDS * sampleRate);
  const loudness = Array.from({ length: Math.floor(samples.length / frame) }, (_, i) => {
    let sum = 0;
    for (let j = i * frame; j < (i + 1) * frame; j++) sum += (samples[j] ?? 0) ** 2;
    return Math.sqrt(sum / frame);
  });
  const threshold = Math.max(300, Math.max(0, ...loudness) * 0.1);
  const spans: [number, number][] = [];
  loudness.forEach((level, i) => {
    if (level < threshold) return;
    const [start, end] = [i * FRAME_SECONDS, (i + 1) * FRAME_SECONDS];
    const last = spans.at(-1);
    if (last && start - last[1] < BRIDGE_SECONDS) last[1] = end;
    else spans.push([start, end]);
  });
  const script = FAKE_SPEECH.split(" ");
  let next = 0;
  const segments = spans.map(([start, end]) => {
    const count = Math.max(1, Math.round((end - start) * WORDS_PER_SECOND));
    const step = (end - start) / count;
    const words = Array.from({ length: count }, (_, i) => ({
      word: script[next++ % script.length] ?? "",
      start: round(start + i * step),
      end: round(start + (i + 0.8) * step),
    }));
    return { start: round(start), end: round(end), text: words.map(({ word }) => word).join(" "), words };
  });
  const text = segments.map(({ text }) => text).join(" ");
  const duration = samples.length / sampleRate;
  return {
    transcription_info: { language: "en", language_probability: 1, duration, duration_after_vad: duration },
    text,
    word_count: text === "" ? 0 : text.split(" ").length,
    segments,
    vtt: "WEBVTT\n",
  };
}

const round = (seconds: number) => Math.round(seconds * 100) / 100;

async function readJson(incoming: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) chunks.push(chunk as Buffer);
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
