import type { CardReply } from "../domain/again-reasons.ts";
import type { PartLog } from "../domain/book.ts";
import type { CallCard } from "../domain/call-notes.ts";
import type { CardAttempt, CardCheckId, CardCheckView } from "../domain/card-checks.ts";
import type { CardId, CardSession } from "../domain/cards.ts";
import type { Job, JobId, JobOf } from "../domain/jobs.ts";
import type { MaterialsView } from "../domain/materials.ts";
import type { Menu } from "../domain/menu.ts";
import type { PictureId, PictureView } from "../domain/pictures.ts";
import type { HistoryView, RecordingId, RecordingsView, RecordingView } from "../domain/recordings.ts";
import type { Settings } from "../domain/settings.ts";
import type { ItemSourcesView, Source, SourceLog, SourceUrl, SourcesView } from "../domain/sources.ts";
import type { TodayView } from "../domain/today.ts";

/**
 * うまくいかなかったわけ。`signIn` は Access のログインが切れたもの。`misconfigured` は LLM の設定が足りないもの。
 * `unknownTopic` は、録っている間に設定からお題が外れたもの。`searchedToday` は、教材の候補を今日はもう探したもの。
 */
export type Failure = "signIn" | "notUndoable" | "misconfigured" | "unknownTopic" | "searchedToday" | "offline" | "failed";

export const FAILURE_TEXT: Readonly<Record<Failure, string>> = {
  signIn: "ログインが切れた。読み込み直すと、ログインの画面に進む",
  notUndoable: "あとの記録があるので、取り消せなかった",
  misconfigured: "LLM の設定が足りない。Worker の vars と secret を確かめる",
  unknownTopic: "このお題は、もう設定にない",
  searchedToday: "今日はもう探した。明日また探せる",
  offline: "つながらなかった。電波のあるところで、もう一度",
  failed: "うまくいかなかった。もう一度",
};

const KNOWN_REASONS: ReadonlySet<unknown> = new Set<Failure>(["signIn", "notUndoable", "misconfigured", "unknownTopic", "searchedToday"]);

export class ApiError extends Error {
  override readonly name = "ApiError";
  readonly failure: Failure;

  constructor(failure: Failure) {
    super(failure);
    this.failure = failure;
  }
}

/** 送る本文。JSON にするものか、そのまま送るもの（録音の WAV）。 */
type Body = { readonly json: unknown } | { readonly bytes: Uint8Array<ArrayBuffer>; readonly type: string };

type Method = "POST" | "PUT" | "DELETE";

/** 自分の Worker の答えなので、形は T のとおりに届く。 */
async function call<T>(path: string, write?: { readonly body: Body; readonly keepalive: boolean; readonly method: Method }): Promise<T> {
  const init: RequestInit =
    write === undefined
      ? {}
      : {
          method: write.method,
          headers: { "Content-Type": "json" in write.body ? "application/json" : write.body.type },
          body: "json" in write.body ? JSON.stringify(write.body.json) : write.body.bytes,
          keepalive: write.keepalive,
        };
  const response = await fetch(path, init).catch(() => {
    throw new ApiError("offline");
  });
  // 204 は本文のない答え（通知の端末の登録と解除）。
  if (response.status === 204) return undefined as T;
  if (response.ok) return (await response.json()) as T;
  const { reason } = (await response.json().catch(() => ({}))) as { reason?: unknown };
  throw new ApiError(KNOWN_REASONS.has(reason) ? (reason as Failure) : "failed");
}

/**
 * 書き込みは送った順に 1 つずつ送り、読むのは送った書き込みの答えが届いてから。
 * カードの答えが入れ替わらず、カードの画面を離れたときの記録を今日の画面が読み落とさない。
 */
let writes: Promise<unknown> = Promise.resolve();

/** `keepalive` の書き込みは画面を離れる間際に送るので、前の書き込みを待たずにすぐ送る。 */
function write<T>(path: string, json: unknown, { keepalive = false, method = "POST" as Method } = {}): Promise<T> {
  return send<T>(path, { json }, keepalive, method);
}

function send<T>(path: string, body: Body, keepalive: boolean, method: Method = "POST"): Promise<T> {
  const request = { body, keepalive, method };
  const sent = keepalive ? call<T>(path, request) : writes.then(() => call<T>(path, request));
  writes = Promise.all([writes, sent.catch(() => undefined)]);
  return sent;
}

const read = <T>(path: string): Promise<T> => writes.then(() => call<T>(path));

export const fetchToday = () => read<TodayView>("/api/today");
/** 練習を記録する。`attached` があれば、その教材と難しさの感想を記録に付ける。 */
export const logPractice = (itemId: string, amount: number, attached: SourceLog | null, part: PartLog | null = null) =>
  write<TodayView>("/api/log", {
    itemId,
    amount,
    ...(attached === null
      ? {}
      : { source: attached.source, ...(attached.difficulty === null ? {} : { difficulty: attached.difficulty }) }),
    ...(part === null ? {} : { part }),
  });
/** 通話のまとめを、練習ごとの今日の記録と、選んだ表現のカードにする。毎日の練習には `minutes` 分、毎週の練習には 1 回を付ける。 */
export const sendCallNotes = (itemIds: readonly string[], minutes: number, cards: readonly CallCard[]) =>
  write<{ today: TodayView; added: number; skipped: number }>("/api/call-notes", { itemIds, minutes, cards });
export const undoEntry = (entryId: number) => write<TodayView>("/api/log/undo", { entryId });
/** 記録を全部消す。メニュー・設定・場面から作ったカードの文は残る。 */
export const resetRecords = () => write<TodayView>("/api/records/reset", {});

export const fetchCards = () => read<CardSession>("/api/cards/session");
export const reviewCard = (cardId: CardId, reply: CardReply) => write<CardSession>(`/api/cards/${cardId}/review`, reply);
/** `replaceUnseen` なら、まだ出していないカードを捨ててから作る。 */
export const generateCards = (replaceUnseen = false) => write<JobOf<"generateCards">>("/api/cards/generate", { replaceUnseen });
export const fetchJob = (jobId: JobId) => read<Job>(`/api/jobs/${jobId}`);
/**
 * 通して録ったカードの録音（16 kHz・モノラルの WAV）と、カードごとの時刻を送る。文字にして確かめるのは、帳面が後で行う。
 * 前に送ったカードの答えが届いてから送る。
 */
export function sendCardCheck(wav: Uint8Array<ArrayBuffer>, cards: readonly CardAttempt[]) {
  const query = new URLSearchParams({ cards: JSON.stringify(cards) });
  return send<CardCheckView>(`/api/card-checks?${query}`, { bytes: wav, type: "audio/wav" }, false);
}
export const fetchCardCheck = (id: CardCheckId) => read<CardCheckView>(`/api/card-checks/${id}`);
export const retryCardCheck = (id: CardCheckId) => write<CardCheckView>(`/api/card-checks/${id}/retry`, {});
export const fetchSettings = () => read<Settings>("/api/settings");
export const saveSettings = (settings: Settings) => write<Settings>("/api/settings", settings, { method: "PUT" });
/** カードと録音の画面で練習した分を記録する。画面を閉じる間際でも届くように keepalive で送る。 */
export const logMinutes = (itemId: string, minutes: number, source: Source | null) =>
  write<TodayView>("/api/log", source === null ? { itemId, amount: minutes } : { itemId, amount: minutes, source }, { keepalive: true });

export const fetchRecordings = () => read<RecordingsView>("/api/recordings");
export const fetchRecording = (id: RecordingId) => read<RecordingView>(`/api/recordings/${id}`);
/** 録音（16 kHz・モノラルの WAV）を送る。文字にするのは、帳面が後で行う。`sourceUrl` があれば、録音に付ける。 */
/** `pictureId` は、絵のお題で見せた絵。 */
export function sendRecording(topicId: string, wav: Uint8Array<ArrayBuffer>, sourceUrl: SourceUrl | null, pictureId: PictureId | null = null) {
  const query = new URLSearchParams({ topic: topicId });
  if (sourceUrl !== null) query.set("source", sourceUrl);
  if (pictureId !== null) query.set("picture", String(pictureId));
  return send<RecordingView>(`/api/recordings?${query}`, { bytes: wav, type: "audio/wav" }, false);
}
export const retryRecording = (id: RecordingId) => write<RecordingView>(`/api/recordings/${id}/retry`, {});
export const fetchHistory = () => read<HistoryView>("/api/history");
export const fetchMenu = () => read<Menu>("/api/menu");
/** 教材を付けた記録。新しい順。 */
export const fetchSources = () => read<SourcesView>("/api/sources");
/** その練習に付けた教材を、URL ごとにまとめたもの。最後に付けたのが新しい順。 */
export const fetchItemSources = (itemId: string) => read<ItemSourcesView>(`/api/sources/${encodeURIComponent(itemId)}`);
/** その練習の教材の候補と、探すときか、押して探せるか。 */
export const fetchMaterials = (itemId: string) => read<MaterialsView>(`/api/materials/${encodeURIComponent(itemId)}`);
/** 教材の候補を探すよう頼む。`asked` は押して頼んだか。そうでなければ、探すときだけ探す。 */
export const findMaterials = (itemId: string, asked: boolean) =>
  write<MaterialsView>(`/api/materials/${encodeURIComponent(itemId)}/find`, { asked });
/** 絵を説明するお題で、次に見せる絵。なければ描き始める。 */
export const fetchPicture = () => read<PictureView>("/api/pictures/current");
/** 今の絵を外して、次の絵を描き始める。 */
export const skipPicture = () => write<PictureView>("/api/pictures/skip", {});
/** もう一度出していた前の絵を飛ばし、新しい絵にする。 */
export const skipReview = () => write<PictureView>("/api/pictures/review/skip", {});
/** 絵のバイトの URL。`<img>` に渡す。 */
export const pictureUrl = (id: PictureId) => `/api/pictures/${id}/image`;
/** 通知の送り主の公開鍵。Worker が通知を使わない設定なら null。 */
export const fetchPushKey = () => read<{ readonly publicKey: string | null }>("/api/push");
/** この端末を通知の送り先にする。`subscription` は `PushSubscription.toJSON()`。 */
export const savePushSubscription = (subscription: unknown) => write<void>("/api/push/subscription", subscription, { method: "PUT" });
/** この端末を通知の送り先から外す。 */
export const deletePushSubscription = (endpoint: string) => write<void>("/api/push/subscription", { endpoint }, { method: "DELETE" });
/** この端末に、試しの通知を送ってもらう。 */
export const sendTestPush = (endpoint: string) => write<{ readonly result: "sent" | "gone" | "failed" }>("/api/push/test", { endpoint });
/** メニューを丸ごと入れ替える。前の記録は消えない。 */
export const saveMenu = (menu: Menu) => write<Menu>("/api/menu", menu, { method: "PUT" });

export function failureOf(error: unknown): Failure {
  return error instanceof ApiError ? error.failure : "failed";
}
