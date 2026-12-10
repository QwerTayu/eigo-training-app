// 教材の候補を Claude に Web で探してもらう文面と、答えを候補に直し、リンクが本当にあるかを確かめる関数。
// LLM の答えは外から来たものとして扱う。題は、YouTube と Spotify なら oEmbed の答えを使い、LLM の書いたものは使わない。
import { CANDIDATES, type Candidate, type FindMaterialsInput, MATERIAL_LEVELS, type MaterialLevel } from "../domain/materials.ts";
import type { SourceUrl } from "../domain/sources.ts";
import { JobFailure } from "./job-failure.ts";
import { isRecord, type LlmRequest, type SearchNotes, type SearchRequest, type Send } from "./llm.ts";

/** 1 回の探しで、検索してよい回数。1 回ごとに料金がかかる。 */
export const MAX_SEARCHES = 5;
/** LLM に挙げてもらう候補の数。確かめで落ちる分を見込んで、見せる数より多くする。 */
const ASK_FOR = 5;
/** LLM の挙げた候補のうち、確かめる数。 */
const MAX_DRAFTS = 6;
/** 確かめるリンクの答えを待つ上限。 */
export const LINK_TIMEOUT_MS = 5000;
/** YouTube の公式の oEmbed。動画があれば題とチャンネルを返し、なければ 4xx を返す。 */
export const YOUTUBE_OEMBED = "https://www.youtube.com/oembed";
/**
 * Spotify の公式の oEmbed。回があれば題を返し、なければ 4xx を返す。番組の名前は返さない。
 * https://developer.spotify.com/documentation/embeds/reference/oembed
 */
export const SPOTIFY_OEMBED = "https://open.spotify.com/oembed";

const MAX_TITLE = 200;
const MAX_CHANNEL = 100;
const MAX_REASON = 120;
/** 抜き出す LLM に見せる、検索で見つかったページの数。 */
const MAX_RESULTS = 40;

const LEVEL_TEXT: Readonly<Record<MaterialLevel, string>> = {
  learner: "made for learners of English: slow, clear speech",
  talk: "TED-style talks and tech talks: natural pace, prepared speech",
  show: "talk shows and casual conversation: fast, informal speech, British English too",
};

const SEARCH_SYSTEM = `You find listening material for an adult Japanese learner of English who practices shadowing: they play a few minutes of a clip and repeat it right after the speaker, staying with the same clip for about five days.

Search the web and recommend real videos or podcast episodes that are available now. Recommend only pages that appeared in your search results. Never guess a URL, a video ID or a Spotify ID.

For a podcast, give the Spotify page of the one episode (https://open.spotify.com/episode/...), not the page of the show. If you found the episode only on Apple Podcasts or another site, search for the same episode on Spotify and give its Spotify URL if one appears in your search results. If the episode is not on Spotify, give the other link.

Choose the format:
- Prefer people talking: sit-down talks, Q&A, interviews, podcasts, talks and lectures, where one or two people speak clearly for most of the time.
- Leave out vlogs that are mostly footage with little speech, YouTube Shorts, music videos, and videos with music over the speech.
- You can see titles and descriptions but not transcripts, so judge the format from them.

Choose the level the request gives:
- learner: ${LEVEL_TEXT.learner}
- talk: ${LEVEL_TEXT.talk}
- show: ${LEVEL_TEXT.show}

Follow the learner's taste. Look first at the favourite channels and the interests. For a creator who mostly makes vlogs, look for their Q&A or sit-down episodes instead. Lines in interests may also say what to avoid.
Do not recommend anything in "used".

When you finish searching, list the candidates. For each, write the exact URL from the search results, the title, the channel or show, the level, and one short line in Japanese on why it suits the learner now.`;

const EXTRACT_SYSTEM = `You copy recommended videos and podcast episodes from research notes into JSON.
Copy only the final recommendations, in their order. Copy each URL exactly as written in the notes or the search results. When the notes give a Spotify episode URL and another link for the same episode, copy the Spotify one. Leave out any recommendation without a URL.
Write the reason as one short line in Japanese, under 60 characters. Set level to "learner", "talk" or "show" as the notes say; when they do not say, use the requested level.`;

/** 候補を探す頼み。段階・感想・今の教材・好み・使った教材を渡す。 */
export function searchRequest(input: FindMaterialsInput): SearchRequest {
  const { level, levelChange, feedback, current, channels, interests, used } = input;
  const lines = [
    `Find ${ASK_FOR} candidates at level "${level}" (${LEVEL_TEXT[level]}).`,
    ...(levelChange === null
      ? []
      : [`The level went ${levelChange} one step from the last search, because of the learner's recent feedback.`]),
    `Feedback on material since the last search: "speech too fast" ${feedback.fast}, "words or content too hard" ${feedback.hard}, "just right" ${feedback.right}, "too easy" ${feedback.easy}, "speech too slow" ${feedback.slow}.`,
    ...(current === null
      ? []
      : [
          `The learner's current material, used on ${current.days} days: ${current.memo === null ? current.url : `${current.memo} (${current.url})`}.`,
        ]),
    JSON.stringify({ channels, interests, used }),
  ];
  return { system: SEARCH_SYSTEM, user: lines.join("\n\n"), maxUses: MAX_SEARCHES };
}

/** 調べた文から、候補を JSON で抜き出してもらう頼み。検索で見つかったページも添える。 */
export function extractRequest(notes: SearchNotes, level: MaterialLevel): LlmRequest {
  const results = notes.results.slice(0, MAX_RESULTS).map(({ title, url }) => `- ${title} — ${url}`);
  return {
    system: EXTRACT_SYSTEM,
    user: [`Requested level: ${level}`, `Notes:\n${notes.text}`, ...(results.length === 0 ? [] : [`Search results:\n${results.join("\n")}`])].join(
      "\n\n",
    ),
    schema: {
      type: "object",
      properties: {
        candidates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              url: { type: "string" },
              title: { type: "string" },
              channel: { type: "string" },
              reason: { type: "string" },
              level: { type: "string", enum: MATERIAL_LEVELS },
            },
            required: ["url", "title", "channel", "reason", "level"],
            additionalProperties: false,
          },
        },
      },
      required: ["candidates"],
      additionalProperties: false,
    },
  };
}

/** LLM の挙げた候補。まだリンクを確かめていない。 */
export interface CandidateDraft {
  readonly url: string;
  readonly title: string;
  readonly channel: string | null;
  readonly reason: string;
  readonly level: MaterialLevel;
}

/**
 * 抜き出した JSON を、確かめる前の候補にする。JSON でないか、候補の並びがなければ JobFailure。
 * 形の違う候補は、その 1 つだけを捨てて数える。https でない URL も捨てる。
 */
export function parseCandidateDrafts(text: string, level: MaterialLevel): { drafts: CandidateDraft[]; dropped: number } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new JobFailure("badOutput", "The candidates were not JSON");
  }
  if (!isRecord(json) || !Array.isArray(json.candidates)) throw new JobFailure("badOutput", "The answer had no candidates");
  const listed: unknown[] = json.candidates;
  const drafts = listed.slice(0, MAX_DRAFTS).flatMap((value): CandidateDraft[] => {
    if (!isRecord(value)) return [];
    const url = typeof value.url === "string" ? httpsUrl(value.url.trim()) : null;
    const title = textOf(value.title, MAX_TITLE);
    if (url === null || title === null) return [];
    const said = MATERIAL_LEVELS.find((known) => known === value.level);
    return [{ url, title, channel: textOf(value.channel, MAX_CHANNEL), reason: textOf(value.reason, MAX_REASON) ?? "", level: said ?? level }];
  });
  return { drafts, dropped: listed.length - drafts.length };
}

/** YouTube の動画。`short` は Shorts。 */
export interface YoutubeVideo {
  readonly id: string;
  readonly short: boolean;
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);

/** YouTube の動画の URL なら、その動画。watch・youtu.be・shorts・live・embed の形を読む。 */
export function youtubeVideo(text: string): YoutubeVideo | null {
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  const host = url.hostname.toLowerCase();
  const [first = "", second = ""] = url.pathname.split("/").filter((part) => part !== "");
  const id =
    host === "youtu.be"
      ? first
      : !YOUTUBE_HOSTS.has(host)
        ? null
        : first === "watch"
          ? url.searchParams.get("v")
          : ["shorts", "live", "embed"].includes(first)
            ? second
            : null;
  return id !== null && VIDEO_ID.test(id) ? { id, short: first === "shorts" } : null;
}

const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;
const SPOTIFY_LOCALE = /^intl-[A-Za-z-]+$/;

/** Spotify の URL か。回のほか、番組・曲などのページも含む。 */
function isSpotify(text: string): boolean {
  return URL.canParse(text) && new URL(text).hostname.toLowerCase() === "open.spotify.com";
}

/** Spotify の回（episode）の URL なら、その id。`/intl-ja/` のような言語の段と、? 以下は読み飛ばす。 */
export function spotifyEpisode(text: string): string | null {
  if (!isSpotify(text)) return null;
  const parts = new URL(text).pathname.split("/").filter((part) => part !== "");
  const [kind = "", id = ""] = SPOTIFY_LOCALE.test(parts[0] ?? "") ? parts.slice(1) : parts;
  return kind === "episode" && SPOTIFY_ID.test(id) ? id : null;
}

/** 1 本の教材として使えないと、聞かずにわかる URL。YouTube の Shorts と、Spotify の回でないページ（番組・曲など）。 */
function unusable(url: string): boolean {
  return youtubeVideo(url)?.short === true || (isSpotify(url) && spotifyEpisode(url) === null);
}

/** 同じ教材かを比べる名前。YouTube は動画の id、Spotify は回の id、ほかは # より前の URL。 */
export function sourceKey(url: string): string {
  const video = youtubeVideo(url);
  if (video) return `youtube:${video.id}`;
  const episode = spotifyEpisode(url);
  if (episode) return `spotify:${episode}`;
  return url.split("#")[0] ?? url;
}

/**
 * 候補のリンクを確かめる。もう使った教材と、同じ教材の 2 つ目と、Shorts と Spotify の回でないページは確かめずに捨てる。
 * 確かめられた候補を、挙げた順に CANDIDATES まで返す。`dropped` は捨てた数で、確かめて見せなかった余りは数えない。
 */
export async function checkCandidates(
  drafts: readonly CandidateDraft[],
  used: readonly string[],
  fetcher: Send,
): Promise<{ candidates: Candidate[]; dropped: number }> {
  const seen = new Set(used.map(sourceKey));
  const fresh = drafts.filter(({ url }) => {
    const key = sourceKey(url);
    if (seen.has(key) || unusable(url)) return false;
    seen.add(key);
    return true;
  });
  const checked = await Promise.all(fresh.map((draft) => checkLink(draft, fetcher)));
  const found = checked.filter((candidate): candidate is Candidate => candidate !== null);
  return { candidates: found.slice(0, CANDIDATES), dropped: drafts.length - found.length };
}

/**
 * 候補のリンクが本当にあるかを確かめる。なければ null。
 * YouTube は公式の oEmbed に聞き、答えた題とチャンネルを使う。URL は https://www.youtube.com/watch?v=<id> にそろえる。
 * Spotify の回も公式の oEmbed に聞き、答えた題を使う。oEmbed は番組の名前を返さないので、チャンネルは LLM の書いたもののまま。
 * URL は https://open.spotify.com/episode/<id> にそろえる。Shorts と、Spotify の回でないページは聞かずに捨てる。
 * ほかは HEAD で聞き（断られたら GET）、2xx なら LLM の題とチャンネルのまま使う。手元の名前や IP の URL は聞かない。
 */
export async function checkLink(draft: CandidateDraft, fetcher: Send): Promise<Candidate | null> {
  const { reason, level } = draft;
  if (unusable(draft.url)) return null;
  const video = youtubeVideo(draft.url);
  if (video) {
    const url = `https://www.youtube.com/watch?v=${video.id}`;
    const json = await oembed(fetcher, YOUTUBE_OEMBED, { url, format: "json" });
    const title = isRecord(json) ? textOf(json.title, MAX_TITLE) : null;
    if (!isRecord(json) || title === null) return null;
    return { url: url as SourceUrl, title, channel: textOf(json.author_name, MAX_CHANNEL), reason, level };
  }
  const episode = spotifyEpisode(draft.url);
  if (episode) {
    const url = `https://open.spotify.com/episode/${episode}`;
    const json = await oembed(fetcher, SPOTIFY_OEMBED, { url });
    const title = isRecord(json) ? textOf(json.title, MAX_TITLE) : null;
    if (title === null) return null;
    return { url: url as SourceUrl, title, channel: draft.channel, reason, level };
  }
  if (!isPublicHost(draft.url)) return null;
  const status = (method: string) =>
    fetchWithin(fetcher, draft.url, { method, redirect: "follow" }, async (response) => {
      await response.body?.cancel();
      return response.status;
    });
  let answered = await status("HEAD");
  if (answered === 403 || answered === 405 || answered === 501) answered = await status("GET");
  if (answered === null || answered < 200 || answered > 299) return null;
  return { url: draft.url as SourceUrl, title: draft.title, channel: draft.channel, reason, level };
}

/** oEmbed に聞き、2xx なら答えの JSON。なければ null。 */
function oembed(fetcher: Send, endpoint: string, params: Record<string, string>): Promise<unknown> {
  return fetchWithin(fetcher, `${endpoint}?${new URLSearchParams(params)}`, { method: "GET" }, async (response) =>
    response.ok ? ((await response.json()) as unknown) : null,
  );
}

/** `LINK_TIMEOUT_MS` のうちに答えを読む。つながらないか、時間内に読めなければ null。 */
async function fetchWithin<T>(fetcher: Send, url: string, init: RequestInit, read: (response: Response) => Promise<T>): Promise<T | null> {
  // AbortSignal.timeout() は使わない。答えが来たあとも時計が残り、帳面がその間ずっと起きたままになる（llm.ts と同じ）。
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), LINK_TIMEOUT_MS);
  try {
    return await read(await fetcher(url, { ...init, signal: deadline.signal }));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const LOCAL_SUFFIXES = [".local", ".localhost", ".internal", ".home.arpa"];

/** ほかのサイトの https の URL か。IP で書いたもの、ドットのない名前、手元の名前は外す。 */
function isPublicHost(text: string): boolean {
  const url = new URL(text);
  const host = url.hostname.toLowerCase();
  return url.protocol === "https:" && host.includes(".") && !IPV4.test(host) && !host.startsWith("[") && !LOCAL_SUFFIXES.some((end) => host.endsWith(end));
}

/** https の URL なら、URL の形に直したもの。 */
function httpsUrl(text: string): string | null {
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  return url.protocol === "https:" ? url.href : null;
}

/** 文字なら、前後の空白を落とし、長すぎれば切る。空か文字でなければ null。 */
function textOf(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text === "" ? null : text.slice(0, max);
}
