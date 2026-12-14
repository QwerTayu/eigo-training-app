// 手元とテストで使う、偽の LLM と偽の whisper。本物の LLM と Workers AI には、どこにも送らない。127.0.0.1 だけで待つ。
// - Anthropic の POST /v1/messages と Ollama の POST /api/chat に、決まったカードか、決まった添削か、決まった確かめで答える。
// - POST /whisper に、Workers AI の whisper と同じ形で答える。音の大きいところに、決まった文の語を並べる。
// - web search の道具を付けた POST /v1/messages に、決まった検索の答えで答え、候補を抜き出す頼みに、決まった候補で答える。
// - GET・HEAD /link?url=<URL> に、教材の候補のリンクの確かめの答えをする。YouTube の oEmbed には FAKE_VIDEOS の動画だけ、
//   ほかのサイトには example.com だけを、あるものとして答える。
// - POST /push?endpoint=<送り先> に、push サービスの代わりに答える。送り先に /gone を含めば 410、ほかは 201。
// - POST /paint に、Workers AI の FLUX と同じ形で、決まった JPEG（FAKE_PICTURE）を答える。描かせる文に FAIL を含めば 500。
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { CARDS_PER_BATCH } from "../../domain/cards.ts";
import type { GrammarId } from "../../domain/grammar.ts";
import type { Feedback } from "../../domain/recordings.ts";
import { DEFAULT_SETTINGS } from "../../domain/settings.ts";
import { parseWav } from "../../domain/wav.ts";

/** 偽の LLM が、絵を説明する録音の添削で返す、絵にあって言わなかったもの。 */
export const FAKE_MISSED = [
  { en: "a man walking a dog", ja: "犬の散歩をしている男の人" },
  { en: "in the background", ja: "奥に" },
];

/** 偽の FLUX が描く絵。JPEG の始まりと終わりだけを持つ、小さなバイトの並び。 */
export const FAKE_PICTURE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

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

/** LLM の答えの形のカード 1 枚。 */
interface FakeCard {
  readonly scene: string;
  readonly grammar: GrammarId;
  readonly ja: string;
  readonly en: string;
  readonly alt: string;
  readonly rule: string;
  readonly phrase: string;
  readonly phraseJa: string;
}

type Entry = readonly [ja: string, en: string, alt: string, grammar: GrammarId, rule: string, phrase?: readonly [en: string, ja: string]];

/**
 * 見本の場面ごとに 4 組。どれも誰のものでもない文。どれも 10 語までで、やさしいの長さに収まる。
 * 場面ごとの最初の 1 組は現在形なので、はじめの 10 組（現在形）の多くが文法に合う。
 */
const BANK: Readonly<Record<string, readonly Entry[]>> = {
  職場で進み具合を報告する: [
    ["資料はもうできています。", "The document is ready now.", "I've finished the document.", "present", "今の様子なので be 動詞の is を使う"],
    ["資料の下書きは、今日中に送ります。", "I'll send you the draft today.", "I'm going to send the draft today.", "future", "これからすることなので I'll（I will）にする"],
    ["思ったより時間がかかっています。", "It's taking longer than I expected.", "It's taking more time than I thought.", "progressive", "今続いていることなので is taking にする"],
    ["昨日の問題は直りました。", "The problem from yesterday is fixed now.", "We fixed yesterday's problem.", "passive", "直された側が主語なので is fixed にする"],
  ],
  上司に相談する: [
    ["少しだけお時間いいですか。", "Do you have a minute?", "Are you free for a minute?", "present", "相手の今の都合なので Do you have で聞く"],
    ["どちらを先にやるべきか、迷っています。", "I'm not sure which one to do first.", "Which one should I do first?", "infinitive", "「どれを〜するか」は which one to do で言える"],
    ["締め切りを少し延ばしてもらえますか。", "Could we push the deadline back a little?", "Could I have a little more time?", "modal", "丁寧に頼むので Could で始める", ["push back", "後ろにずらす"]],
    ["進め方について、意見をもらえますか。", "Can I get your advice on this?", "What do you think I should do?", "modal", "頼むときは Can I get 〜? が使いやすい"],
  ],
  会議で意見を言う: [
    ["その案に賛成です。", "I agree with that idea.", "I think that's a good idea.", "present", "今の考えなので現在形の agree を使う", ["agree with", "〜に賛成する"]],
    ["まず小さく試してみるのはどうでしょう。", "How about trying it on a small scale first?", "Why don't we try a small test first?", "gerund", "How about のあとは動詞を -ing にする"],
    ["費用のほうが心配です。", "I'm more worried about the cost.", "The cost worries me more.", "comparison", "「より〜」は more を付けて比べる"],
    ["来週までに決める必要がありますね。", "We need to decide by next week, right?", "We have to decide by next week.", "infinitive", "need のあとは to と動詞の元の形を続ける"],
  ],
  店で頼む: [
    ["これの小さいサイズはありますか。", "Do you have this in a smaller size?", "Is there a smaller size of this?", "present", "店にあるかを聞くので Do you have を使う"],
    ["持ち帰りでお願いします。", "Can I get this to go?", "I'd like this to go, please.", "modal", "頼むときは Can I get 〜? が使いやすい", ["to go", "持ち帰りで"]],
    ["カードで払えますか。", "Can I pay by card?", "Do you take cards?", "modal", "できるかを聞くので Can I 〜? にする"],
    ["どれがいちばん人気ですか。", "Which one is the most popular?", "What's your most popular one?", "comparison", "「いちばん」は the most を付ける"],
  ],
  道や交通で困る: [
    ["この電車は空港に行きますか。", "Does this train go to the airport?", "Is this the train for the airport?", "present", "主語が this train なので Does で聞く"],
    ["バスがまだ来ません。", "The bus hasn't come yet.", "The bus isn't here yet.", "present-perfect", "「まだ〜していない」は hasn't と yet で言う"],
    ["駅までの道を教えてもらえますか。", "Could you tell me the way to the station?", "How do I get to the station?", "modal", "丁寧に頼むので Could you で始める"],
    ["どこで乗り換えるのかわかりません。", "I don't know where to change trains.", "Where should I change trains?", "infinitive", "「どこで〜するか」は where to で言える", ["change trains", "電車を乗り換える"]],
  ],
  住まいのトラブルを伝える: [
    ["お湯が出ません。", "The hot water doesn't work.", "There's no hot water.", "present", "今の様子なので doesn't で打ち消す"],
    ["鍵が回らなくて、部屋に入れません。", "The key won't turn, so I can't get in.", "I can't open the door with my key.", "modal", "「できない」は can't を動詞の前に置く", ["get in", "中に入る"]],
    ["上の階の音がうるさいです。", "It's noisy upstairs.", "The people upstairs are loud.", "present", "今の様子なので It's（It is）を使う"],
    ["修理の人は、いつ来られますか。", "When can someone come to fix it?", "When will the repair person come?", "question", "時を聞くので When で始める"],
  ],
  雑談で自分のことを話す: [
    ["週末は、たいてい走りに行きます。", "I usually go running on weekends.", "On weekends I often go for a run.", "present", "いつもすることは現在形で言う", ["go running", "走りに行く"]],
    ["ここに来て、まだ 3 か月くらいです。", "I've been here for about three months.", "I came here about three months ago.", "present-perfect", "今まで続いていることは have been と for で言う"],
    ["最近、料理を始めました。", "I started cooking recently.", "I've recently started cooking.", "past", "始めたのは前のことなので started にする"],
    ["前は、もっと寒いところに住んでいました。", "I used to live somewhere colder.", "I lived in a colder place before.", "past", "前のことなので used to で言う", ["used to", "前は〜していた"]],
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
    {
      said: "I go to the park",
      better: "I went to the park",
      why: "先週末のことなので、過去形の went にする。",
      category: "tense",
      grammar: "past",
      sentence: { en: "Last weekend I went to the park with a friend.", ja: "先週末、友だちと公園に行きました。" },
    },
    {
      said: "played the badminton",
      better: "played badminton",
      why: "スポーツの名前には the を付けない。",
      category: "article",
      grammar: null,
      sentence: { en: "We played badminton.", ja: "バドミントンをしました。" },
    },
    {
      said: "eat lunch",
      better: "ate lunch",
      why: "played と同じく過去のことなので、ate にする。",
      category: "tense",
      grammar: "past",
      sentence: { en: "We ate lunch under a big tree.", ja: "大きな木の下でお昼を食べました。" },
    },
    {
      said: "It was very fun day",
      better: "It was a really fun day",
      why: "数えられる day には a が要る。",
      category: "article",
      grammar: null,
      sentence: { en: "It was a really fun day.", ja: "本当に楽しい一日でした。" },
    },
  ],
  phrases: [
    { en: "We ended up staying until sunset.", ja: "思ったより長くいたことを言うときに使う。" },
    { en: "It was a nice change of pace.", ja: "いつもと違って気分転換になった、という意味。" },
  ],
};

/** 添削を、LLM が答える形にする。文法のない間違いは "none"、カードにする文は sentence と sentenceJa に分ける。 */
export function correctionAnswer({ rewrite, mistakes, phrases }: Feedback): unknown {
  return {
    rewrite,
    mistakes: mistakes.map(({ sentence, ...mistake }) => ({
      ...mistake,
      grammar: mistake.grammar ?? "none",
      sentence: sentence?.en ?? "",
      sentenceJa: sentence?.ja ?? "",
    })),
    phrases,
  };
}

/** 偽の LLM が、確かめで最初のカードに返す、文法の間違いのわけ。 */
export const FAKE_JUDGE_REASON = "見本と同じ形に直す。";

/** カードの確かめの答え。最初のカードは文法の間違いにして見本の英語に直し、ほかのカードは通じたことにする。 */
export function judgeAnswer(cards: readonly { readonly index: number; readonly model: string }[]): unknown {
  return {
    cards: cards.map(({ index, model }) =>
      index === 0
        ? { index, verdict: "grammar-mistake", corrected: model, reason: FAKE_JUDGE_REASON, category: "tense" }
        : { index, verdict: "ok", corrected: "", reason: "", category: "none" },
    ),
  };
}

/**
 * 偽の LLM が挙げる教材の候補。どれも作りもので、本物のチャンネルや動画ではない。
 * 3 本目の動画は FAKE_VIDEOS にないので、確かめで落ちる。題は oEmbed の答えと違えておき、どちらを使ったかを見分ける。
 * 5 本目は Spotify の回で、言語の段と ? 以下の付いた URL で挙げ、確かめで形をそろえる。
 */
export const FAKE_CANDIDATES = [
  {
    url: "https://www.youtube.com/watch?v=fakeTalk001",
    title: "Engineer abroad Q&A (title from the LLM)",
    channel: "Example Dev Stories",
    reason: "座って質問に答える回で、話す時間が長い",
  },
  {
    url: "https://youtu.be/fakeTalk002",
    title: "Giving a tech talk (title from the LLM)",
    channel: "Example Talks",
    reason: "準備した講演で、はっきり話す",
  },
  {
    url: "https://www.youtube.com/watch?v=fakeGone999",
    title: "A video that does not exist",
    channel: "Example Missing",
    reason: "確かめで落ちる見本",
  },
  {
    url: "https://example.com/podcast/episode-12",
    title: "Example Podcast #12: working remotely",
    channel: "Example Podcast",
    reason: "2 人の会話で、速さがちょうどよい",
  },
  {
    url: "https://open.spotify.com/intl-ja/episode/fakeEpisode00000000001?si=fake",
    title: "Example Chat episode 7 (title from the LLM)",
    channel: "Example Chat",
    reason: "2 人の雑談で、聞き取りやすい",
  },
] as const;

/** 偽の oEmbed が、あるものとして答える動画。 */
export const FAKE_VIDEOS: Readonly<Record<string, { readonly title: string; readonly author_name: string }>> = {
  fakeTalk001: { title: "Sit-down Q&A: my first year as an engineer abroad", author_name: "Example Dev Stories" },
  fakeTalk002: { title: "How I prepare a tech talk", author_name: "Example Talks" },
};

/** 偽の Spotify の oEmbed が、あるものとして答える回。本物と同じく、番組の名前は返さない。 */
export const FAKE_EPISODES: Readonly<Record<string, { readonly title: string }>> = {
  fakeEpisode00000000001: { title: "Episode 7: small talk at work" },
};

/** 偽の web search が数える、検索の回数。 */
export const FAKE_SEARCHES = 2;

/** web search の道具を付けた頼みへの答え。検索 1 回分の結果と、候補を挙げた文。 */
function searchAnswer(): unknown[] {
  const toolUse = { type: "server_tool_use", id: "srvtoolu_fake", name: "web_search", input: { query: "sit-down English talks" } };
  const results = FAKE_CANDIDATES.map(({ url, title }) => ({ type: "web_search_result", url, title, encrypted_content: "fake", page_age: null }));
  const notes = FAKE_CANDIDATES.map(({ url, title, channel, reason }, i) => `${i + 1}. ${title} — ${channel} — ${url} — ${reason}`);
  return [
    { type: "text", text: "Let me search for sit-down talks." },
    toolUse,
    { type: "web_search_tool_result", tool_use_id: "srvtoolu_fake", content: results },
    { type: "text", text: `Here are the candidates:\n${notes.join("\n")}` },
  ];
}

/** 候補を抜き出す頼みへの答え。段階は、頼みの「Requested level」のもの。 */
function candidatesAnswer(body: Readonly<Record<string, unknown>>): unknown {
  const messages = Array.isArray(body.messages) ? (body.messages as { role?: unknown; content?: unknown }[]) : [];
  const user = String(messages.findLast(({ role }) => role === "user")?.content ?? "");
  const level = /^Requested level: (\w+)/.exec(user)?.[1] ?? "learner";
  return { candidates: FAKE_CANDIDATES.map((candidate) => ({ ...candidate, level })) };
}

/** リンクの確かめへの答え。YouTube の oEmbed は FAKE_VIDEOS の動画、Spotify の oEmbed は FAKE_EPISODES の回、ほかは example.com だけ、あるものとする。 */
function linkAnswer(target: string): { status: number; body: unknown } {
  if (!URL.canParse(target)) return { status: 400, body: { error: "Not a URL" } };
  const url = new URL(target);
  if (url.hostname === "www.youtube.com" && url.pathname === "/oembed") {
    const asked = url.searchParams.get("url") ?? "";
    const id = URL.canParse(asked) ? (new URL(asked).searchParams.get("v") ?? "") : "";
    const video = FAKE_VIDEOS[id];
    return video ? { status: 200, body: { type: "video", version: "1.0", ...video } } : { status: 404, body: "Not Found" };
  }
  if (url.hostname === "open.spotify.com" && url.pathname === "/oembed") {
    const asked = url.searchParams.get("url") ?? "";
    const id = /^https:\/\/open\.spotify\.com\/episode\/(\w+)$/.exec(asked)?.[1] ?? "";
    const episode = FAKE_EPISODES[id];
    return episode
      ? { status: 200, body: { type: "rich", version: "1.0", provider_name: "Spotify", provider_url: "https://spotify.com", ...episode } }
      : { status: 404, body: "Not Found" };
  }
  return url.hostname === "example.com" ? { status: 200, body: "ok" } : { status: 404, body: "Not Found" };
}

/** 場面を順に回して並べる。1 回分の CARDS_PER_BATCH 枚で、どの場面も出る。 */
const ROUND_ROBIN: readonly FakeCard[] = [0, 1, 2, 3].flatMap((i) =>
  DEFAULT_SETTINGS.scenes.flatMap((scene) => {
    const entry = BANK[scene]?.[i];
    if (!entry) return [];
    const [ja, en, alt, grammar, rule, phrase] = entry;
    return [{ scene, grammar, ja, en, alt, rule, phrase: phrase?.[0] ?? "", phraseJa: phrase?.[1] ?? "" }];
  }),
);

export async function startFakeLlm({ port = 0, delayMs = 0 }: { port?: number; delayMs?: number } = {}): Promise<FakeLlm> {
  const requests: FakeRequest[] = [];
  const forLlm: FakeAnswer[] = [];
  const forWhisper: FakeAnswer[] = [];
  let cursor = 0;

  /**
   * 決まったカードを、前の続きから頼まれた数だけ。一回りすると、同じ英文がまた出る。
   * 頼まれていない場面・文法のカードは、頼まれたものに付け替える。文法を付け替えたカードには、決まりの 1 行を付けない。
   */
  const nextCards = (scenes: readonly string[], grammar: readonly string[]): FakeCard[] =>
    Array.from({ length: CARDS_PER_BATCH }, (_, i) => {
      const card = ROUND_ROBIN[cursor++ % ROUND_ROBIN.length] ?? ROUND_ROBIN[0];
      if (!card) throw new Error("The fake has no cards");
      const scene = scenes.includes(card.scene) ? card.scene : (scenes[i % scenes.length] ?? card.scene);
      const asked = grammar.length === 0 || grammar.includes(card.grammar);
      return asked ? { ...card, scene } : { ...card, scene, grammar: grammar[0] as GrammarId, rule: "" };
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
    // 偽の push サービス。送り先に /gone を含めば、端末が通知を止めたとして 410、ほかは受けたとして 201。
    if (incoming.method === "POST" && path.startsWith("/push?")) {
      const endpoint = new URLSearchParams(path.slice("/push?".length)).get("endpoint") ?? "";
      outgoing.writeHead(endpoint.includes("/gone") ? 410 : 201);
      return outgoing.end();
    }
    if (incoming.method === "POST" && path === "/paint") {
      if (String(body.prompt ?? "").includes("FAIL")) return reply(500, { error: "fake" });
      return reply(200, { image: Buffer.from(FAKE_PICTURE).toString("base64") });
    }
    if (path.startsWith("/link?")) {
      const { status, body: linked } = linkAnswer(new URLSearchParams(path.slice("/link?".length)).get("url") ?? "");
      return reply(status, linked);
    }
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
      if (isCorrection(body)) {
        const answer = correctionAnswer(FAKE_FEEDBACK) as Record<string, unknown>;
        const withMissed = asksMissed(body) ? { ...answer, missed: FAKE_MISSED } : answer;
        // 前に言わなかったものは、最初のものだけを今回言えたことにする。
        const earlier = earlierMissedOf(body);
        return JSON.stringify(earlier.length > 0 ? { ...withMissed, recalled: earlier.map((en, i) => ({ en, mentioned: i === 0 })) } : withMissed);
      }
      if (isJudging(body)) return JSON.stringify(judgeAnswer(judgedCards(body)));
      if (isExtracting(body)) return JSON.stringify(candidatesAnswer(body));
      return JSON.stringify({ cards: nextCards(enumOf(body, "scene"), enumOf(body, "grammar")) });
    };
    const model = typeof body.model === "string" ? body.model : "fake";
    if (incoming.method === "POST" && path === "/v1/messages") {
      if (answer?.kind === "refusal") {
        return reply(200, { type: "message", role: "assistant", model, content: [], stop_reason: "refusal", stop_details: { type: "refusal", category: null } });
      }
      if (isSearching(body) && answer?.kind !== "text") {
        const usage = { input_tokens: 0, output_tokens: 0, server_tool_use: { web_search_requests: FAKE_SEARCHES } };
        return reply(200, { type: "message", role: "assistant", model, content: searchAnswer(), stop_reason: "end_turn", usage });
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

/** 同じ絵の 2 回目以降の添削で渡された、前に言わなかったものの英語。 */
function earlierMissedOf(body: Readonly<Record<string, unknown>>): string[] {
  const [message] = (body.messages as { content: unknown }[] | undefined) ?? [];
  const content = message?.content;
  const text = typeof content === "string" ? content : Array.isArray(content) ? String((content.at(-1) as { text?: unknown } | undefined)?.text ?? "") : "";
  try {
    const user = JSON.parse(text) as { earlierMissed?: { en: string }[] };
    return (user.earlierMissed ?? []).map(({ en }) => en);
  } catch {
    return [];
  }
}

/** 絵を説明する録音の添削で、言わなかったものも頼まれたか。 */
function asksMissed(body: Readonly<Record<string, unknown>>): boolean {
  return (schemaOf(body) as { properties?: { missed?: unknown } } | undefined)?.properties?.missed !== undefined;
}

/** 添削を頼まれたか。添削の Schema には rewrite がある。 */
function isCorrection(body: Readonly<Record<string, unknown>>): boolean {
  return (schemaOf(body) as { properties?: { rewrite?: unknown } } | undefined)?.properties?.rewrite !== undefined;
}

/** Web で調べるよう頼まれたか。web search の道具が付いている。 */
function isSearching(body: Readonly<Record<string, unknown>>): boolean {
  return Array.isArray(body.tools) && body.tools.some((tool: unknown) => String((tool as { type?: unknown } | null)?.type).startsWith("web_search"));
}

/** 教材の候補を抜き出すよう頼まれたか。候補の Schema の候補には reason がある。 */
function isExtracting(body: Readonly<Record<string, unknown>>): boolean {
  const schema = schemaOf(body) as { properties?: { candidates?: { items?: { properties?: { reason?: unknown } } } } } | undefined;
  return schema?.properties?.candidates?.items?.properties?.reason !== undefined;
}

/** カードの確かめを頼まれたか。確かめの Schema のカードには verdict がある。 */
function isJudging(body: Readonly<Record<string, unknown>>): boolean {
  const schema = schemaOf(body) as { properties?: { cards?: { items?: { properties?: { verdict?: unknown } } } } } | undefined;
  return schema?.properties?.cards?.items?.properties?.verdict !== undefined;
}

/** 確かめを頼まれたカード。頼みの最後の user の文が、`{ cards: [...] }` の JSON。 */
function judgedCards(body: Readonly<Record<string, unknown>>): { index: number; model: string }[] {
  const messages = Array.isArray(body.messages) ? (body.messages as { role?: unknown; content?: unknown }[]) : [];
  const user = messages.findLast(({ role }) => role === "user")?.content;
  try {
    const { cards } = JSON.parse(String(user)) as { cards?: { index: number; model: string }[] };
    return cards ?? [];
  } catch {
    return [];
  }
}

/** 頼みの JSON Schema にある、カードの欄の選び方の一覧。場面がなければ見本の場面、文法がなければ空。 */
function enumOf(body: Readonly<Record<string, unknown>>, field: "scene" | "grammar"): string[] {
  const schema = schemaOf(body) as
    | { properties?: { cards?: { items?: { properties?: Record<string, { enum?: unknown } | undefined> } } } }
    | undefined;
  const values = schema?.properties?.cards?.items?.properties?.[field]?.enum;
  if (Array.isArray(values) && values.length > 0) return values.map(String);
  return field === "scene" ? [...DEFAULT_SETTINGS.scenes] : [];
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
