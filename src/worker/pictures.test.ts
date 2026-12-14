// 手元の入口を workerd で動かし、絵を説明するお題の絵を描いて見せ、録音に付けるところを確かめる。FLUX は偽物。
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { TestHarness } from "wrangler";
import type { PictureView } from "../domain/pictures.ts";
import type { RecordingView } from "../domain/recordings.ts";
import { DEFAULT_SETTINGS, OLD_PICTURE_SCENES } from "../domain/settings.ts";
import { recordingOf } from "./testing/audio.ts";
import { FAKE_MISSED, FAKE_PICTURE, type FakeLlm, startFakeLlm } from "./testing/fake-llm.ts";
import { startApp } from "./testing/local.ts";

const ORIGIN = "http://127.0.0.1:8787";
const PICTURE = DEFAULT_SETTINGS.topics.find(({ picture }) => picture)?.id ?? "";
const TALK = recordingOf([
  [0.5, false],
  [4, true],
  [1, false],
]);

let app: TestHarness;
let fake: FakeLlm;

beforeAll(async () => {
  fake = await startFakeLlm();
  app = await startApp({ main: "src/worker/dev.ts", vars: { ANTHROPIC_BASE_URL: fake.url, WHISPER_URL: fake.url } });
}, 60_000);
afterAll(async () => {
  await app.close();
  await fake.close();
});
beforeEach(async () => {
  const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
  for (const table of ["recording_audio", "recordings", "pictures", "jobs", "settings"]) await storage.exec(`DELETE FROM ${table}`);
  await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });
});

function send(path: string, init: { method?: string; body?: Uint8Array | string; type?: string } = {}) {
  const { method = "GET", body, type } = init;
  const fromPage = method === "GET" ? { "Sec-Fetch-Site": "same-origin" } : { Origin: ORIGIN };
  return app.getWorker().fetch(`${ORIGIN}${path}`, {
    method,
    headers: { "CF-Connecting-IP": "127.0.0.1", ...fromPage, ...(type ? { "Content-Type": type } : {}) },
    ...(body === undefined ? {} : { body }),
  });
}

async function json<T>(response: Response, status = 200): Promise<T> {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body).slice(0, 300)).toBe(status);
  return body as T;
}

/** 今の絵が描き終わるまで待つ。alarm は本物なので、少し待つ。 */
async function drawn(): Promise<PictureView> {
  for (let i = 0; i < 200; i++) {
    const view = await json<PictureView>(await send("/api/pictures/current"));
    if (view.picture && view.picture.status !== "drawing") return view;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("The picture wasn't drawn in time");
}

/** 録音の仕事が、添削まで終わるか失敗するまで待つ。 */
async function settled(id: number): Promise<RecordingView> {
  for (let i = 0; i < 200; i++) {
    const view = await json<RecordingView>(await send(`/api/recordings/${id}`));
    if (view.recording.feedback || view.job?.status === "failed") return view;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Recording ${id} didn't settle in time`);
}

const upload = (topic: string) => send(`/api/recordings?topic=${topic}`, { method: "POST", body: TALK, type: "audio/wav" });

async function setScenes(pictureScenes: string[]) {
  const settings = await json<Record<string, unknown>>(await send("/api/settings"));
  await json(await send("/api/settings", { method: "PUT", body: JSON.stringify({ ...settings, pictureScenes }), type: "application/json" }));
}

describe("/api/pictures", () => {
  test("はじめて開くと、設定の最初の場面の絵を描き始め、描けたら絵のバイトを返す", async () => {
    const first = await json<PictureView>(await send("/api/pictures/current"));
    expect(first.picture).toMatchObject({ scene: DEFAULT_SETTINGS.pictureScenes[0], status: "drawing" });
    expect(first.job?.kind).toBe("drawPicture");
    const ready = await drawn();
    expect(ready.picture).toMatchObject({ id: first.picture?.id, status: "ready" });
    const image = await send(`/api/pictures/${ready.picture?.id}/image`);
    expect(image.status).toBe(200);
    expect(image.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(FAKE_PICTURE);
  });

  test("別の絵にすると、今の絵を外し、次の場面の絵を描く", async () => {
    const first = (await drawn()).picture;
    const skipped = await json<PictureView>(await send("/api/pictures/skip", { method: "POST" }));
    expect(skipped.picture).toMatchObject({ scene: DEFAULT_SETTINGS.pictureScenes[1], status: "drawing" });
    expect(skipped.picture?.id).not.toBe(first?.id);
  });

  test("描けなかった絵は failed になり、仕事にわけが残る", async () => {
    await setScenes(["a FAIL scene"]);
    const view = await drawn();
    expect(view.picture?.status).toBe("failed");
    expect(view.job).toMatchObject({ status: "failed", error: { reason: "providerError" } });
    expect((await send(`/api/pictures/${view.picture?.id}/image`)).status).toBe(404);
  });
});

describe("絵の場面の見本", () => {
  test("前の見本のままの場面は、帳面が起きたときに今の見本に替え、書き換えた場面はそのまま", async () => {
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    const put = async (pictureScenes: readonly string[]) => {
      await storage.exec("INSERT OR REPLACE INTO settings (id, value) VALUES (1, ?)", JSON.stringify({ ...DEFAULT_SETTINGS, pictureScenes }));
      await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });
      return (await json<{ pictureScenes: string[] }>(await send("/api/settings"))).pictureScenes;
    };
    expect(await put(OLD_PICTURE_SCENES)).toEqual(DEFAULT_SETTINGS.pictureScenes);
    expect(await put(["a quiet library"])).toEqual(["a quiet library"]);
    expect(await put(OLD_PICTURE_SCENES.slice(1))).toEqual(OLD_PICTURE_SCENES.slice(1));
  });
});

describe("絵のお題で録る", () => {
  test("見せる絵がまだなければ 409 で断り、録音を置かない", async () => {
    expect(await json(await upload(PICTURE), 409)).toEqual({ reason: "noPicture" });
  });

  test("描けた絵を録音に付けて使ったことにし、次の絵を先に描き始める", async () => {
    const shown = (await drawn()).picture;
    const view = await json<RecordingView>(await upload(PICTURE), 202);
    expect(view.recording.pictureId).toBe(shown?.id);
    const next = await json<PictureView>(await send("/api/pictures/current"));
    expect(next.picture?.id).not.toBe(shown?.id);
    expect(next.picture?.scene).toBe(DEFAULT_SETTINGS.pictureScenes[1]);
    // 使った絵のバイトは、録音の結果から見られるように残す。
    expect((await send(`/api/pictures/${shown?.id}/image`)).status).toBe(200);
  });

  test("絵のお題の録音は、設定の LLM によらず Claude に絵を見せて添削し、言わなかったものを残す", async () => {
    const settings = await json<Record<string, unknown>>(await send("/api/settings"));
    await json(await send("/api/settings", { method: "PUT", body: JSON.stringify({ ...settings, provider: "qwen" }), type: "application/json" }));
    await drawn();
    const queued = await json<RecordingView>(await upload(PICTURE), 202);
    const done = await settled(queued.recording.id);
    expect(done.recording.feedback?.missed).toEqual(FAKE_MISSED);
    const asked = fake.requests.filter(({ path }) => path === "/v1/messages").at(-1);
    const [content] = (asked?.body as { messages: { content: unknown[] }[] }).messages;
    expect(content?.content[0]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: Buffer.from(FAKE_PICTURE).toString("base64") },
    });
  });

  test("絵のお題でない録音には、絵を付けない", async () => {
    const practice = DEFAULT_SETTINGS.topics.find(({ measured, picture }) => !measured && !picture)?.id ?? "";
    expect((await json<RecordingView>(await upload(practice), 202)).recording.pictureId).toBeNull();
  });
});

describe("前の絵をもう一度説明する", () => {
  const DAY = 86_400_000;

  /** 新しい絵を 1 枚説明し、添削まで待つ。 */
  async function describeNew(): Promise<RecordingView> {
    const shown = (await drawn()).picture;
    const queued = await json<RecordingView>(await send(`/api/recordings?topic=${PICTURE}&picture=${shown?.id}`, { method: "POST", body: TALK, type: "audio/wav" }), 202);
    return settled(queued.recording.id);
  }

  /** 録音と絵の時刻を `days` 日前にずらす。 */
  async function ageRecording(recording: RecordingView, days: number) {
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    const at = Date.now() - days * DAY;
    await storage.exec("UPDATE recordings SET created_at = ? WHERE id = ?", at, recording.recording.id);
    await storage.exec("UPDATE pictures SET used_at = ? WHERE id = ?", at, recording.recording.pictureId);
  }

  test("新しい絵を 3 枚説明し、14 日たった絵があれば、その絵と前に言わなかったものを出す", async () => {
    const first = await describeNew();
    await describeNew();
    const third = await describeNew();
    expect((await json<PictureView>(await send("/api/pictures/current"))).review).toBeNull();
    await ageRecording(first, 15);

    const view = await json<PictureView>(await send("/api/pictures/current"));
    expect(view.picture).toMatchObject({ id: first.recording.pictureId, status: "ready" });
    expect(view.review).toEqual({ recordingId: first.recording.id, days: 15, missed: FAKE_MISSED });
    expect(third.repeatOf).toBeNull();
  });

  test("もう一度説明すると、前の録音と比べ、前に言わなかったものを今回言えたかを残し、次は新しい絵に戻る", async () => {
    const first = await describeNew();
    await describeNew();
    await describeNew();
    await ageRecording(first, 15);
    const next = await json<PictureView>(await send("/api/pictures/current"));

    const queued = await json<RecordingView>(
      await send(`/api/recordings?topic=${PICTURE}&picture=${next.picture?.id}`, { method: "POST", body: TALK, type: "audio/wav" }),
      202,
    );
    const again = await settled(queued.recording.id);
    expect(again.recording.pictureId).toBe(first.recording.pictureId);
    expect(again.repeatOf).toEqual({ days: 15 });
    expect(again.previous?.numbers).toEqual(first.recording.speech?.numbers);
    expect(again.recording.feedback?.recalled).toEqual([
      { ...FAKE_MISSED[0], mentioned: true },
      { ...FAKE_MISSED[1], mentioned: false },
    ]);
    const after = await json<PictureView>(await send("/api/pictures/current"));
    expect(after.review).toBeNull();
    expect(after.picture?.id).not.toBe(first.recording.pictureId);
  });

  test("新しい絵にすると、その前の絵はもう出さない。今見せていない絵を付けた録音は 409 で断る", async () => {
    const first = await describeNew();
    await describeNew();
    await describeNew();
    await ageRecording(first, 15);
    expect((await json<PictureView>(await send("/api/pictures/current"))).review).not.toBeNull();
    const fresh = await json<PictureView>(await send("/api/pictures/review/skip", { method: "POST" }));
    expect(fresh.review).toBeNull();
    expect(fresh.picture?.id).not.toBe(first.recording.pictureId);
    expect((await json<PictureView>(await send("/api/pictures/current"))).review).toBeNull();
    const wrong = await send(`/api/recordings?topic=${PICTURE}&picture=${first.recording.pictureId}`, { method: "POST", body: TALK, type: "audio/wav" });
    expect(await json(wrong, 409)).toEqual({ reason: "noPicture" });
  });
});
