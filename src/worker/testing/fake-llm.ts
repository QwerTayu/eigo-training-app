// 手元とテストで使う、偽の LLM。Anthropic の POST /v1/messages と Ollama の POST /api/chat に、
// 決まったカードで答える。本物の LLM には、どこにも送らない。127.0.0.1 だけで待つ。
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { CARDS_PER_BATCH, type CardDraft } from "../../domain/cards.ts";
import { DEFAULT_SETTINGS } from "../../domain/settings.ts";

/** 決まったカードの代わりに、次の 1 回だけ返すもの。 */
export type FakeAnswer =
  /** LLM の答えの文（Claude は text のブロック、Ollama は message.content）。 */
  | { readonly kind: "text"; readonly text: string }
  /** HTTP のエラー。 */
  | { readonly kind: "status"; readonly status: number; readonly body: unknown }
  /** Claude が断った答え。 */
  | { readonly kind: "refusal" }
  /** `until` が済むまで待ってから、決まったカードで答える。仕事が動いている間を確かめるため。 */
  | { readonly kind: "hold"; readonly until: Promise<void> };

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
  /** 次の頼みから順に返す答え。使い切ると、決まったカードに戻る。 */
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

/** 場面を順に回して並べる。1 回分の CARDS_PER_BATCH 枚で、どの場面も出る。 */
const ROUND_ROBIN: readonly CardDraft[] = [0, 1, 2, 3].flatMap((i) =>
  DEFAULT_SETTINGS.scenes.flatMap((scene) => {
    const pair = BANK[scene]?.[i];
    return pair ? [{ scene, ja: pair[0], en: pair[1] }] : [];
  }),
);

export async function startFakeLlm({ port = 0, delayMs = 0 }: { port?: number; delayMs?: number } = {}): Promise<FakeLlm> {
  const requests: FakeRequest[] = [];
  const queued: FakeAnswer[] = [];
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
    const answer = queued.shift();
    if (answer?.kind === "hold") await answer.until;
    if (answer?.kind === "status") return reply(answer.status, answer.body);
    const text = () => (answer?.kind === "text" ? answer.text : JSON.stringify({ cards: nextCards(scenesOf(body)) }));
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
    queue: (...answers) => void queued.push(...answers),
    close: () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

/** 頼みの JSON Schema にある、場面の一覧。Claude は output_config.format.schema、Ollama は format にある。 */
function scenesOf(body: Readonly<Record<string, unknown>>): string[] {
  const outputConfig = body.output_config as { format?: { schema?: unknown } } | undefined;
  const schema = (outputConfig?.format?.schema ?? body.format) as
    | { properties?: { cards?: { items?: { properties?: { scene?: { enum?: unknown } } } } } }
    | undefined;
  const scenes = schema?.properties?.cards?.items?.properties?.scene?.enum;
  return Array.isArray(scenes) && scenes.length > 0 ? scenes.map(String) : [...DEFAULT_SETTINGS.scenes];
}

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
