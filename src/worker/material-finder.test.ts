// 教材の候補を探す頼みと、答えを候補に直す関数と、リンクの確かめを、偽の HTTP の口で確かめる。本物の YouTube と Spotify には送らない。
import { describe, expect, test, vi } from "vitest";
import { parseDay } from "../domain/day.ts";
import type { FindMaterialsInput } from "../domain/materials.ts";
import { parseSourceUrl } from "../domain/sources.ts";
import { JobFailure } from "./job-failure.ts";
import type { Send } from "./llm.ts";
import {
  type CandidateDraft,
  checkCandidates,
  checkLink,
  extractRequest,
  LINK_TIMEOUT_MS,
  MAX_SEARCHES,
  parseCandidateDrafts,
  searchRequest,
  SPOTIFY_OEMBED,
  sourceKey,
  spotifyEpisode,
  YOUTUBE_OEMBED,
  youtubeVideo,
} from "./material-finder.ts";

const INPUT: FindMaterialsInput = {
  itemId: "shadowing",
  day: parseDay("2026-12-10") ?? expect.unreachable(),
  asked: false,
  level: "talk",
  levelChange: "up",
  feedback: { fast: 0, hard: 2, right: 1, easy: 3, slow: 4 },
  current: { url: parseSourceUrl("https://example.com/clip", "url"), memo: "Example talk", days: 5 },
  channels: ["Example English Lab (@example-lab)"],
  interests: ["Engineers working abroad", "Avoid music videos"],
  used: [parseSourceUrl("https://example.com/clip", "url")],
};

const draft = (url: string, title = "Title from the LLM"): CandidateDraft => ({
  url,
  title,
  channel: "Channel from the LLM",
  reason: "ゆっくり話す",
  level: "talk",
});

interface Asked {
  readonly url: string;
  readonly method: string | undefined;
}

/** 頼まれた URL を書き留め、`answer` の答えを返す口。 */
function fakeFetch(answer: (url: string, method: string) => Response): { fetcher: Send; asked: Asked[] } {
  const asked: Asked[] = [];
  const fetcher: Send = async (url, init) => {
    asked.push({ url, method: init.method });
    return answer(url, init.method ?? "GET");
  };
  return { fetcher, asked };
}

const EPISODE = "4rOoJ6Egrf8K2IrywzwOMk";

/** oEmbed に、id が known の動画と回だけを答える偽物。Spotify は番組の名前を返さない。ほかのサイトは example.com だけ 200。 */
const web = (known: readonly string[]) =>
  fakeFetch((url) => {
    if (url.startsWith(SPOTIFY_OEMBED)) {
      const asked = (new URL(new URL(url).searchParams.get("url") ?? "").pathname.split("/").at(-1)) ?? "";
      return known.includes(asked)
        ? Response.json({ type: "rich", version: "1.0", provider_name: "Spotify", title: `Real episode ${asked}` })
        : new Response("Not Found", { status: 404 });
    }
    if (url.startsWith(YOUTUBE_OEMBED)) {
      const asked = new URL(new URL(url).searchParams.get("url") ?? "").searchParams.get("v") ?? "";
      return known.includes(asked)
        ? Response.json({ type: "video", title: `Real title ${asked}`, author_name: "Real Channel" })
        : new Response("Not Found", { status: 404 });
    }
    return new Response(null, { status: new URL(url).hostname === "example.com" ? 200 : 404 });
  });

describe("searchRequest", () => {
  test("段階・変えたわけ・感想・今の教材・好み・使った教材を渡し、検索の回数を決める", () => {
    const { system, user, maxUses } = searchRequest(INPUT);
    expect(maxUses).toBe(MAX_SEARCHES);
    expect(system).toContain("Shorts");
    expect(system).toContain("Q&A");
    expect(user).toContain('level "talk"');
    expect(user).toContain("went up one step");
    expect(user).toContain('"too easy" 3');
    expect(user).toContain('"words or content too hard" 2');
    expect(user).toContain('"speech too slow" 4');
    expect(user).toContain("used on 5 days: Example talk (https://example.com/clip)");
    expect(system).toContain("https://open.spotify.com/episode/");
    expect(system).toContain("Apple Podcasts");
    expect(JSON.parse(user.split("\n\n").at(-1) ?? "")).toEqual({
      channels: INPUT.channels,
      interests: INPUT.interests,
      used: ["https://example.com/clip"],
    });
  });

  test("段階を変えず、今の教材がなければ、その文は入れない", () => {
    const { user } = searchRequest({ ...INPUT, levelChange: null, current: null });
    expect(user).not.toContain("went");
    expect(user).not.toContain("current material");
  });
});

describe("extractRequest", () => {
  test("調べた文と、検索で見つかったページを渡し、候補の形を schema で縛る", () => {
    const request = extractRequest(
      { text: "1. Example talk https://www.youtube.com/watch?v=abcdefghijk", results: [{ url: "https://example.com/a", title: "A" }], searches: 2 },
      "show",
    );
    expect(request.user).toContain("Requested level: show");
    expect(request.user).toContain("- A — https://example.com/a");
    expect(request.schema).toMatchObject({ required: ["candidates"], additionalProperties: false });
  });
});

describe("parseCandidateDrafts", () => {
  test("候補を読み、前後の空白を落とす。チャンネルが空なら null、段階がなければ頼んだ段階", () => {
    const text = JSON.stringify({
      candidates: [
        { url: " https://www.youtube.com/watch?v=abcdefghijk ", title: " Talk ", channel: " ", reason: "合う", level: "learner" },
        { url: "https://example.com/podcast/1", title: "Podcast", channel: "Show", reason: "", level: "expert" },
      ],
    });
    expect(parseCandidateDrafts(text, "talk")).toEqual({
      drafts: [
        { url: "https://www.youtube.com/watch?v=abcdefghijk", title: "Talk", channel: null, reason: "合う", level: "learner" },
        { url: "https://example.com/podcast/1", title: "Podcast", channel: "Show", reason: "", level: "talk" },
      ],
      dropped: 0,
    });
  });

  test("URL が https でないか、題のない候補は、その 1 つだけを捨てて数える", () => {
    const text = JSON.stringify({
      candidates: [
        { url: "http://example.com/a", title: "Plain http" },
        { url: "javascript:alert(1)", title: "Script" },
        { url: "https://example.com/b", title: "" },
        "https://example.com/c",
        { url: "https://example.com/d", title: "Kept" },
      ],
    });
    const { drafts, dropped } = parseCandidateDrafts(text, "talk");
    expect(drafts.map(({ url }) => url)).toEqual(["https://example.com/d"]);
    expect(dropped).toBe(4);
  });

  test("JSON でないか、候補の並びがなければ badOutput", () => {
    for (const text of ["not json", "{}", '{"candidates":"none"}']) {
      const error = (() => {
        try {
          parseCandidateDrafts(text, "talk");
        } catch (caught) {
          return caught;
        }
      })();
      expect(error).toBeInstanceOf(JobFailure);
      expect((error as JobFailure).reason).toBe("badOutput");
    }
  });
});

describe("youtubeVideo と sourceKey", () => {
  test("watch・youtu.be・shorts・live・embed の URL から動画の id を読み、Shorts を見分ける", () => {
    expect(youtubeVideo("https://www.youtube.com/watch?v=abcdefghijk&t=30s")).toEqual({ id: "abcdefghijk", short: false });
    expect(youtubeVideo("https://youtu.be/abcdefghijk?si=x")).toEqual({ id: "abcdefghijk", short: false });
    expect(youtubeVideo("https://m.youtube.com/watch?v=abcdefghijk")).toEqual({ id: "abcdefghijk", short: false });
    expect(youtubeVideo("https://www.youtube.com/shorts/abcdefghijk")).toEqual({ id: "abcdefghijk", short: true });
    expect(youtubeVideo("https://www.youtube.com/live/abcdefghijk")).toEqual({ id: "abcdefghijk", short: false });
    for (const url of ["https://www.youtube.com/@example", "https://www.youtube.com/watch?v=short", "https://example.com/watch?v=abcdefghijk", "x"]) {
      expect(youtubeVideo(url), url).toBeNull();
    }
  });

  test("同じ動画は、URL の形が違っても同じ名前。ほかの URL は # の前で比べる", () => {
    expect(sourceKey("https://youtu.be/abcdefghijk")).toBe(sourceKey("https://www.youtube.com/watch?v=abcdefghijk&t=5"));
    expect(sourceKey("https://example.com/a#part")).toBe("https://example.com/a");
  });
});

describe("spotifyEpisode と sourceKey", () => {
  test("Spotify の回の URL から id を読む。言語の段と ? 以下は読み飛ばし、番組や曲のページは回ではない", () => {
    expect(spotifyEpisode(`https://open.spotify.com/episode/${EPISODE}`)).toBe(EPISODE);
    expect(spotifyEpisode(`https://open.spotify.com/episode/${EPISODE}?si=abc123`)).toBe(EPISODE);
    expect(spotifyEpisode(`https://open.spotify.com/intl-ja/episode/${EPISODE}?si=abc123`)).toBe(EPISODE);
    for (const url of [
      `https://open.spotify.com/show/${EPISODE}`,
      `https://open.spotify.com/track/${EPISODE}`,
      "https://open.spotify.com/episode/tooShort",
      `https://example.com/episode/${EPISODE}`,
      `https://podcasts.apple.com/us/podcast/example/id1?i=1`,
    ]) {
      expect(spotifyEpisode(url), url).toBeNull();
    }
  });

  test("同じ回は、言語の段や ? 以下が違っても同じ名前", () => {
    expect(sourceKey(`https://open.spotify.com/intl-ja/episode/${EPISODE}?si=x`)).toBe(sourceKey(`https://open.spotify.com/episode/${EPISODE}`));
  });
});

describe("checkLink", () => {
  test("YouTube は oEmbed に聞き、LLM の題ではなく oEmbed の題とチャンネルを使い、URL をそろえる", async () => {
    const { fetcher, asked } = web(["abcdefghijk"]);
    expect(await checkLink(draft("https://youtu.be/abcdefghijk?t=3"), fetcher)).toEqual({
      url: "https://www.youtube.com/watch?v=abcdefghijk",
      title: "Real title abcdefghijk",
      channel: "Real Channel",
      reason: "ゆっくり話す",
      level: "talk",
    });
    expect(asked).toEqual([
      { url: `${YOUTUBE_OEMBED}?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dabcdefghijk&format=json`, method: "GET" },
    ]);
  });

  test("oEmbed が答えない動画、題のない答え、Shorts は捨てる", async () => {
    expect(await checkLink(draft("https://www.youtube.com/watch?v=zzzzzzzzzzz"), web([]).fetcher)).toBeNull();
    const untitled = fakeFetch(() => Response.json({ author_name: "Someone" })).fetcher;
    expect(await checkLink(draft("https://www.youtube.com/watch?v=abcdefghijk"), untitled)).toBeNull();
    const { fetcher, asked } = web(["abcdefghijk"]);
    expect(await checkLink(draft("https://www.youtube.com/shorts/abcdefghijk"), fetcher)).toBeNull();
    expect(asked).toEqual([]);
  });

  test("Spotify の回は oEmbed に聞き、oEmbed の題と LLM の番組の名前を使い、URL をそろえる", async () => {
    const { fetcher, asked } = web([EPISODE]);
    expect(await checkLink(draft(`https://open.spotify.com/intl-ja/episode/${EPISODE}?si=abc`), fetcher)).toEqual({
      url: `https://open.spotify.com/episode/${EPISODE}`,
      title: `Real episode ${EPISODE}`,
      channel: "Channel from the LLM",
      reason: "ゆっくり話す",
      level: "talk",
    });
    expect(asked).toEqual([{ url: `${SPOTIFY_OEMBED}?url=https%3A%2F%2Fopen.spotify.com%2Fepisode%2F${EPISODE}`, method: "GET" }]);
  });

  test("oEmbed が答えない回と、題のない答えは捨てる。番組や曲のページは聞かずに捨てる", async () => {
    expect(await checkLink(draft(`https://open.spotify.com/episode/${EPISODE}`), web([]).fetcher)).toBeNull();
    const untitled = fakeFetch(() => Response.json({ type: "rich", provider_name: "Spotify" })).fetcher;
    expect(await checkLink(draft(`https://open.spotify.com/episode/${EPISODE}`), untitled)).toBeNull();
    const { fetcher, asked } = web([EPISODE]);
    expect(await checkLink(draft(`https://open.spotify.com/show/${EPISODE}`), fetcher)).toBeNull();
    expect(await checkLink(draft(`https://open.spotify.com/intl-ja/track/${EPISODE}`), fetcher)).toBeNull();
    expect(asked).toEqual([]);
  });

  test("Spotify の oEmbed が時間内に答えなければ捨てる", async () => {
    vi.useFakeTimers();
    try {
      const silent: Send = (_, init) =>
        new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
      const checking = checkLink(draft(`https://open.spotify.com/episode/${EPISODE}`), silent);
      await vi.advanceTimersByTimeAsync(LINK_TIMEOUT_MS);
      expect(await checking).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test("ほかのサイトは HEAD で聞き、2xx なら LLM の題のまま使う。HEAD を断られたら GET で聞き直す", async () => {
    const { fetcher, asked } = web([]);
    expect(await checkLink(draft("https://example.com/podcast/1"), fetcher)).toMatchObject({ url: "https://example.com/podcast/1", title: "Title from the LLM" });
    expect(await checkLink(draft("https://missing.example.org/a"), fetcher)).toBeNull();
    expect(asked.map(({ method }) => method)).toEqual(["HEAD", "HEAD"]);

    const headless = fakeFetch((_, method) => new Response(null, { status: method === "HEAD" ? 405 : 200 }));
    expect(await checkLink(draft("https://example.com/b"), headless.fetcher)).not.toBeNull();
    expect(headless.asked.map(({ method }) => method)).toEqual(["HEAD", "GET"]);
  });

  test("つながらないリンクと、手元の名前や IP の URL は捨て、手元には聞かない", async () => {
    const down = fakeFetch(() => {
      throw new TypeError("Network connection lost");
    });
    expect(await checkLink(draft("https://example.com/a"), down.fetcher)).toBeNull();
    const { fetcher, asked } = web([]);
    for (const url of ["https://192.0.2.1/a", "https://localhost/a", "https://printer.local/a", "https://[::1]/a"]) {
      expect(await checkLink(draft(url), fetcher), url).toBeNull();
    }
    expect(asked).toEqual([]);
  });
});

describe("checkCandidates", () => {
  test("Spotify の番組のページと、同じ回の 2 つ目は聞かずに捨てる", async () => {
    const { fetcher, asked } = web([EPISODE]);
    const { candidates, dropped } = await checkCandidates(
      [
        draft(`https://open.spotify.com/show/${EPISODE}`),
        draft(`https://open.spotify.com/episode/${EPISODE}`),
        draft(`https://open.spotify.com/intl-ja/episode/${EPISODE}?si=x`),
      ],
      [],
      fetcher,
    );
    expect(candidates.map(({ url }) => url)).toEqual([`https://open.spotify.com/episode/${EPISODE}`]);
    expect(dropped).toBe(2);
    expect(asked).toHaveLength(1);
  });

  test("使った教材・同じ動画の 2 つ目・確かめられない候補を捨て、挙げた順に 3 本まで返す", async () => {
    const { fetcher } = web(["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc", "ddddddddddd"]);
    const { candidates, dropped } = await checkCandidates(
      [
        draft("https://www.youtube.com/watch?v=aaaaaaaaaaa"),
        draft("https://youtu.be/aaaaaaaaaaa"),
        draft("https://www.youtube.com/watch?v=usedusedxyz"),
        draft("https://www.youtube.com/watch?v=goneGONE123"),
        draft("https://www.youtube.com/watch?v=bbbbbbbbbbb"),
        draft("https://example.com/podcast/2"),
        draft("https://www.youtube.com/watch?v=ccccccccccc"),
      ],
      ["https://www.youtube.com/watch?v=usedusedxyz&t=1"],
      fetcher,
    );
    expect(candidates.map(({ url }) => url)).toEqual([
      "https://www.youtube.com/watch?v=aaaaaaaaaaa",
      "https://www.youtube.com/watch?v=bbbbbbbbbbb",
      "https://example.com/podcast/2",
    ]);
    // 確かめて見せなかった 4 本目は数えない。
    expect(dropped).toBe(3);
  });
});
