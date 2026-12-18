import { DurableObject } from "cloudflare:workers";
import { type CardReply, MISSED_TO_REUSE, missedRanking, type ReasonedAnswer } from "../domain/again-reasons.ts";
import {
  type CardAttempt,
  type CardCheck,
  type CardCheckId,
  type CardCheckSummary,
  type CardCheckView,
  type CardVerdict,
  type CheckedCard,
  heardPerCard,
  type Judgment,
  overturns,
  summaryOfCheck,
} from "../domain/card-checks.ts";
import {
  type Box,
  type Card,
  type CardAnswer,
  type CardDraft,
  type CardId,
  type CardSession,
  type CardWithState,
  CARDS_PER_BATCH,
  type GenerateCardsInput,
  type GenerateCardsResult,
  englishKey,
  type ReviewResult,
  review,
  todayQueue,
} from "../domain/cards.ts";
import { CALL_SCENE, type CallCard } from "../domain/call-notes.ts";
import { checkPartLog, type PartLog, type PartResult, recentGrammar } from "../domain/book.ts";
import { addDays, type Day, weekStart } from "../domain/day.ts";
import { chooseGrammar, type GrammarAnswer, type GrammarId, isGrammarId } from "../domain/grammar.ts";
import {
  advance,
  isKind,
  isStale,
  type Job,
  type JobError,
  type JobEvent,
  type JobId,
  type JobKind,
  type JobOf,
  nextWake,
} from "../domain/jobs.ts";
import { type Level, nextLevel } from "../domain/level.ts";
import {
  type CurrentSource,
  FIRST_LEVEL,
  type FindMaterialsInput,
  type MaterialsView,
  nextMaterialLevel,
  type PastSearch,
  type SearchPlan,
  searchPlan,
} from "../domain/materials.ts";
import { itemFor, type Menu, parseMenu } from "../domain/menu.ts";
import { CARDS_PER_RECORDING, MISTAKE_WINDOW_DAYS, mistakeDrafts, weakGrammar } from "../domain/mistakes.ts";
import {
  type Feedback,
  HISTORY_DAYS,
  type HistoryView,
  historyView,
  measureSpeech,
  type Mistake,
  mistakesOf,
  type Recording,
  type RecordingId,
  type RecordingMode,
  type RecordingsView,
  type RecordingView,
  type SpeechNumbers,
  summaryOf,
  type TimedWord,
} from "../domain/recordings.ts";
import { type Report, reportOf } from "../domain/report.ts";
import sample from "../domain/sample-menu.json" with { type: "json" };
import {
  daysSince,
  dueReview,
  KEEP_PICTURES,
  nextScene,
  type Picture,
  type PictureId,
  type PictureView,
  picturePrompt,
  REVIEW_WINDOW_DAYS,
} from "../domain/pictures.ts";
import { type ClockTime, dueReminder, type ReminderMessage, reminderOf, testReminderOf } from "../domain/reminders.ts";
import { DEFAULT_SETTINGS, OLD_PICTURE_SCENES, type ProviderName, parseSettings, type Settings } from "../domain/settings.ts";
import { DIFFICULTIES, type Difficulty, type ItemSourcesView, type SourceLog, type SourceUrl, type SourcesView } from "../domain/sources.ts";
import { mostCommonMistake, type NextSignals } from "../domain/suggest.ts";
import { type LogEntry, type TodayView, todayView } from "../domain/today.ts";
import { parseWav } from "../domain/wav.ts";
import type { Env } from "./app.ts";
import { type JudgeItem, judgeRequest, parseJudgments } from "./card-judge.ts";
import { cardRequest, parseCardDrafts } from "./card-writer.ts";
import { correctionRequest, parseFeedback } from "./coach.ts";
import { ConfigError, readClaudeConfig, readPushConfig } from "./config.ts";
import { JobFailure } from "./job-failure.ts";
import { claudeSearch, connect, type Llm, type Send, type WebSearch } from "./llm.ts";
import { checkCandidates, extractRequest, parseCandidateDrafts, searchRequest, sourceKey } from "./material-finder.ts";
import { connectPainter, type Painter, type Painting } from "./painter.ts";
import { connectTranscriber, type Transcriber } from "./transcriber.ts";
import { type PushResult, type PushSubscription, sendPush } from "./web-push.ts";

/** 記録を変えたときの答え。断ったときは、わけだけを返す。 */
export type Outcome = { readonly view: TodayView } | { readonly refused: "unknownItem" | "unknownPart" | "badRequest" | "notUndoable" };

/** 文を作る仕事を頼んだときの答え。LLM の設定が足りなければ、並べずに断る。 */
/** 通話のまとめを書いた結果。足したカードと、もうあって飛ばしたカードの枚数。 */
export type CallNotesOutcome =
  | { readonly view: TodayView; readonly added: number; readonly skipped: number }
  | { readonly refused: "unknownItem" };

export type JobOutcome = { readonly job: Job } | { readonly refused: "misconfigured"; readonly problem: string };

/** 録音を置いたときの答え。設定にないお題なら断る。 */
/** noPicture は、絵のお題なのに、見せられる絵がまだない。 */
export type RecordingOutcome = { readonly view: RecordingView } | { readonly refused: "unknownTopic" | "noPicture" };

/**
 * 教材の候補を探すよう頼んだときの答え。`queued` は、新しく探し始めたか。
 * 教材を付けない練習とメニューにない練習、押して探すのが今日はもうできないとき、Claude の設定が足りないときは断る。
 */
export type MaterialsOutcome =
  | { readonly view: MaterialsView; readonly queued: boolean }
  | { readonly refused: "unknownItem" | "searchedToday" }
  | { readonly refused: "misconfigured"; readonly problem: string };

/** 通して録ったカードの録音を置いたときの答え。帳面にあるカードが 1 枚もなければ断る。 */
export type CardCheckOutcome = { readonly view: CardCheckView } | { readonly refused: "unknownCard" };

/** 試しの通知の結果。notSubscribed は、その送り先を帳面が知らない。gone は送り先が消えていたので、帳面からも消した。 */
export type TestPushOutcome =
  | { readonly result: "sent" | "gone" | "failed" }
  | { readonly refused: "notSubscribed" | "pushOff" };

/** 送った通知の記録を、この日数だけ残す。 */
const KEEP_SENT_DAYS = 7;

type LogRow = { id: number; day: string; item_id: string; unit: string; amount: number };

type SourceRow = { id: number; day: string; item_id: string; source_url: string; source_memo: string | null };

type ItemSourceRow = { source_url: string; source_memo: string | null; difficulty: string | null; days: number; last_day: string };

type CardRow = {
  id: number;
  scene: string;
  ja: string;
  en: string;
  created_at: number;
  alt: string | null;
  grammar: string | null;
  rule: string | null;
  phrase_en: string | null;
  phrase_ja: string | null;
  recording_id: number | null;
  mistake_said: string | null;
  mistake_why: string | null;
  box: number | null;
  due: string | null;
  reviewed_on: string | null;
  reviewed_at: number | null;
  introduced_on: string | null;
};

type RecordingRow = {
  id: number;
  day: string;
  created_at: number;
  topic_id: string;
  topic_title: string;
  mode: string;
  duration_ms: number;
  source_url: string | null;
  picture_id: number | null;
  transcript: string | null;
  numbers: string | null;
  feedback: string | null;
  job_id: number | null;
};

type CardCheckRow = {
  id: number;
  day: string;
  created_at: number;
  duration_ms: number;
  cards: string;
  words: string | null;
  verdicts: string | null;
  job_id: number | null;
};

type AnswerRow = { card_id: number; day: string; result: string };

type JobRow = {
  id: number;
  kind: string;
  status: string;
  provider: string;
  input: string;
  result: string | null;
  error: string | null;
  attempts: number;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
};

const CARD_COLUMNS = `c.id, c.scene, c.ja, c.en, c.created_at, c.alt, c.grammar, c.rule, c.phrase_en, c.phrase_ja,
  c.recording_id, c.mistake_said, c.mistake_why,
  r.box, r.due, r.reviewed_on, r.reviewed_at, r.introduced_on
  FROM cards c LEFT JOIN card_reviews r ON r.card_id = c.id`;

/**
 * あとから足した列と、その型。前からある帳面にも足し、足す前に作ったカードでは、どれも NULL。
 * - 裏の欄と、作ったときの難しさ。録音の間違いから作ったカードには、難しさがない。
 * - 録音の間違いから作ったカードの、録音と、話した言い方と、なぜ直したか。LLM が場面から作ったカードでは NULL。
 */
const CARD_EXTRA_COLUMNS = {
  level: "TEXT",
  grammar: "TEXT",
  rule: "TEXT",
  alt: "TEXT",
  phrase_en: "TEXT",
  phrase_ja: "TEXT",
  recording_id: "INTEGER",
  mistake_said: "TEXT",
  mistake_why: "TEXT",
} as const;

/**
 * 記録に付けた教材と、難しさの感想（Difficulty）。あとから足した列なので、前からある帳面にも足す。
 * 教材を付けない記録、感想を押さなかった記録、足す前の記録では NULL。
 */
const LOG_SOURCE_COLUMNS = ["source_url", "source_memo", "difficulty"] as const;
/**
 * 記録に付けた区切りと、終わりのテストの正解の数と、記録したときの問題の数。あとから足した列なので、前からある帳面にも足す。
 * 区切りを付けない記録と足す前の記録では NULL。点数を入れなかった記録では、part_score だけが NULL。
 */
const LOG_PART_COLUMNS = { part_id: "TEXT", part_score: "INTEGER", part_questions: "INTEGER" } as const;
/** 記録の画面に並べる、教材を付けた記録の数。 */
const RECENT_SOURCES = 100;

/** LLM に見せる、もう帳面にある英文の数。同じ文を作らないように頼む。 */
const AVOID_RECENT = 60;

const RECORDING_COLUMNS = "id, day, created_at, topic_id, topic_title, mode, duration_ms, source_url, picture_id, transcript, numbers, feedback, job_id";
/** 録音の画面に並べる、新しい録音の数。 */
const RECENT_RECORDINGS = 5;
/** 音を帳面に置くときの 1 行の大きさ。SQLite の 1 行の上限（2 MB）より小さくする。 */
const AUDIO_PIECE_BYTES = 1024 * 1024;

const CARD_CHECK_COLUMNS = "id, day, created_at, duration_ms, cards, words, verdicts, job_id";
/**
 * 確かめで、もう一度に戻すカードの「言えた」を探す幅。録音を置いた時刻から、録音の長さとこれだけを引いた時刻まで。
 * 止めてから送り終えるまでの時間を見込む。言えたにしたカードは、その日のうちにまた出ないので、ほかの回の答えは入らない。
 */
const CHECK_ANSWER_SLACK_MS = 10 * 60_000;

/** 文字にするまでの音を置く表。録音と、通して録ったカードの録音で、同じ形にする。 */
const AUDIO_TABLES = {
  recording: { table: "recording_audio", owner: "recording_id" },
  check: { table: "card_check_audio", owner: "check_id" },
} as const;
type AudioTable = (typeof AUDIO_TABLES)[keyof typeof AUDIO_TABLES];

/** 教材の候補を探すときに LLM に見せ、候補から外す、記録に付けた教材の数。 */
const USED_SOURCES = 60;
/** 探すときかを決めるのに読む、その練習の前の探しの数。1 日 3 回までなので、7 日より前まで届く。 */
const PAST_SEARCHES = 30;

/** 難しさを決めるのに読む、最近の答えの数。nextLevel が見る最初の答え 20 回より十分多くする。 */
const LEVEL_ANSWERS = 200;

/**
 * メニュー・記録・カード・仕事・設定を持つ、ただ 1 つの帳面。名前は `me` だけを使う。
 * SQLite の操作は同期で、await をはさまない処理の途中には、ほかのリクエストが割り込まない。
 *
 * 文を作る仕事は、並べたらすぐ答え、alarm() で 1 つずつ動かす。LLM を待つ間も、ほかのリクエストには答える。
 * 動かしている間に帳面が止まっても、止まったと見る時刻に alarm が鳴り、仕事を並べ直すか失敗にする。
 */
export class Notebook extends DurableObject<Env> {
  readonly #sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#sql = ctx.storage.sql;
    this.#sql.exec("CREATE TABLE IF NOT EXISTS menu (id INTEGER PRIMARY KEY CHECK (id = 1), items TEXT NOT NULL)");
    // AUTOINCREMENT は、消した記録の番号を使い回さないため。取り消しを送り直しても、あとの記録を消さない。
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day TEXT NOT NULL,
      item_id TEXT NOT NULL,
      unit TEXT NOT NULL CHECK (unit IN ('minutes', 'times')),
      amount INTEGER NOT NULL CHECK (amount > 0),
      created_at INTEGER NOT NULL
    )`);
    this.#sql.exec("CREATE INDEX IF NOT EXISTS logs_by_day ON logs (day)");
    const logColumns = new Set(this.#sql.exec<{ name: string }>("PRAGMA table_info(logs)").toArray().map(({ name }) => name));
    for (const column of LOG_SOURCE_COLUMNS) {
      if (!logColumns.has(column)) this.#sql.exec(`ALTER TABLE logs ADD COLUMN ${column} TEXT`);
    }
    for (const [column, type] of Object.entries(LOG_PART_COLUMNS)) {
      if (!logColumns.has(column)) this.#sql.exec(`ALTER TABLE logs ADD COLUMN ${column} ${type}`);
    }
    this.#sql.exec("CREATE INDEX IF NOT EXISTS logs_by_source ON logs (source_url) WHERE source_url IS NOT NULL");
    this.#sql.exec("INSERT OR IGNORE INTO menu (id, items) VALUES (1, ?)", JSON.stringify(parseMenu(sample)));
    // en_key は englishKey(en)。同じ英文の 2 枚目は入れない。
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scene TEXT NOT NULL,
      ja TEXT NOT NULL,
      en TEXT NOT NULL,
      en_key TEXT NOT NULL UNIQUE,
      job_id INTEGER,
      created_at INTEGER NOT NULL
    )`);
    const cardColumns = new Set(this.#sql.exec<{ name: string }>("PRAGMA table_info(cards)").toArray().map(({ name }) => name));
    for (const [column, type] of Object.entries(CARD_EXTRA_COLUMNS)) {
      if (!cardColumns.has(column)) this.#sql.exec(`ALTER TABLE cards ADD COLUMN ${column} ${type}`);
    }
    // 一度でも答えたカードの、復習の状態。
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS card_reviews (
      card_id INTEGER PRIMARY KEY REFERENCES cards (id),
      box INTEGER NOT NULL CHECK (box BETWEEN 1 AND 5),
      due TEXT NOT NULL,
      reviewed_on TEXT NOT NULL,
      reviewed_at INTEGER NOT NULL,
      introduced_on TEXT NOT NULL
    )`);
    // カードへの答えを、1 回ずつ残す。難しさと文法を、答えに合わせて選ぶ。
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS card_answers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      card_id INTEGER NOT NULL REFERENCES cards (id),
      day TEXT NOT NULL,
      result TEXT NOT NULL CHECK (result IN ('said', 'again')),
      answered_at INTEGER NOT NULL
    )`);
    // もう一度のわけ（AgainReason の JSON）は、あとから足した列。言えた答え、わけを飛ばした答え、足す前の答えでは NULL。
    const answerColumns = new Set(this.#sql.exec<{ name: string }>("PRAGMA table_info(card_answers)").toArray().map(({ name }) => name));
    if (!answerColumns.has("reason")) this.#sql.exec("ALTER TABLE card_answers ADD COLUMN reason TEXT");
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
      provider TEXT NOT NULL,
      input TEXT NOT NULL,
      result TEXT,
      error TEXT,
      attempts INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      finished_at INTEGER
    )`);
    // 録音。words は文字にした語と時刻、numbers・feedback は SpeechNumbers・Feedback の JSON。job_id はいちばん新しい仕事。
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS recordings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      topic_id TEXT NOT NULL,
      topic_title TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('measured', 'practice')),
      duration_ms INTEGER NOT NULL,
      transcript TEXT,
      words TEXT,
      numbers TEXT,
      feedback TEXT,
      job_id INTEGER
    )`);
    // 録音に付けた教材の URL は、あとから足した列。足す前の録音では NULL。
    const recordingColumns = new Set(this.#sql.exec<{ name: string }>("PRAGMA table_info(recordings)").toArray().map(({ name }) => name));
    if (!recordingColumns.has("source_url")) this.#sql.exec("ALTER TABLE recordings ADD COLUMN source_url TEXT");
    // 絵を説明するお題で見せた絵も、あとから足した列。足す前の録音と、絵のお題でない録音では NULL。
    if (!recordingColumns.has("picture_id")) this.#sql.exec("ALTER TABLE recordings ADD COLUMN picture_id INTEGER");
    // 文字にするまでの音（WAV）。AUDIO_PIECE_BYTES ごとに切って置き、文字にできたら消す。
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS recording_audio (
      recording_id INTEGER NOT NULL REFERENCES recordings (id),
      seq INTEGER NOT NULL,
      data BLOB NOT NULL,
      PRIMARY KEY (recording_id, seq)
    )`);
    // 通して録ったカードの録音。cards は CheckedCard[]、words は文字にした語と時刻、verdicts は CardVerdict[] の JSON。
    // job_id はいちばん新しい仕事。あとから足した表なので、前からある帳面にも、ここで作る。
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS card_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      cards TEXT NOT NULL,
      words TEXT,
      verdicts TEXT,
      job_id INTEGER
    )`);
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS card_check_audio (
      check_id INTEGER NOT NULL REFERENCES card_checks (id),
      seq INTEGER NOT NULL,
      data BLOB NOT NULL,
      PRIMARY KEY (check_id, seq)
    )`);
    // 絵を説明するお題の絵。image は描けたら入り、KEEP_PICTURES より古い絵では消す。
    // used_at は、録音に使ったか「別の絵にする」で外した時刻。外していない、いちばん新しい絵が、次に見せる絵。
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS pictures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scene TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('drawing', 'ready', 'failed')),
      media_type TEXT,
      image BLOB,
      used_at INTEGER,
      job_id INTEGER
    )`);
    // もう一度説明したか、もう一度説明するのを飛ばした時刻。あとから足した列。
    const pictureColumns = new Set(this.#sql.exec<{ name: string }>("PRAGMA table_info(pictures)").toArray().map(({ name }) => name));
    if (!pictureColumns.has("reviewed_at")) this.#sql.exec("ALTER TABLE pictures ADD COLUMN reviewed_at INTEGER");
    // 通知を受け取る端末。endpoint は push サービスの送り先、p256dh と auth は本文を包む端末の鍵（どれも base64url）。
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`);
    // 送ったか、目標に届いていて送らなかった通知の時刻。同じ日の同じ時刻を 2 度は扱わない。
    this.#sql.exec("CREATE TABLE IF NOT EXISTS reminders_sent (day TEXT NOT NULL, time TEXT NOT NULL, PRIMARY KEY (day, time))");
    this.#sql.exec("CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL)");
    this.#sql.exec("INSERT OR IGNORE INTO settings (id, value) VALUES (1, ?)", JSON.stringify(DEFAULT_SETTINGS));
    // 録音のお題は、あとから設定に足した。お題のない前の形の設定には、見本のお題を入れる。
    this.#sql.exec(
      "UPDATE settings SET value = json_set(value, '$.topics', json(?)) WHERE id = 1 AND json_type(value, '$.topics') IS NULL",
      JSON.stringify(DEFAULT_SETTINGS.topics),
    );
    // 絵の場面の見本は、物の少ない 1 つの出来事に替えた。前の見本のまま書き換えていない設定は、今の見本にする。
    this.#sql.exec(
      "UPDATE settings SET value = json_set(value, '$.pictureScenes', json(?)) WHERE id = 1 AND json_extract(value, '$.pictureScenes') = json(?)",
      JSON.stringify(DEFAULT_SETTINGS.pictureScenes),
      JSON.stringify(OLD_PICTURE_SCENES),
    );
    // 難しさの感想の「難しい」と「遅すぎ」は、あとから足した。前の形の、教材の候補を探す仕事の感想の数には 0 を入れる。
    this.#sql.exec(
      `UPDATE jobs SET input = json_set(input, '$.feedback.hard', 0, '$.feedback.slow', 0)
       WHERE kind = 'findMaterials' AND json_type(input, '$.feedback.hard') IS NULL`,
    );
  }

  today(today: Day): TodayView {
    const entries = this.#sql
      .exec<LogRow>("SELECT id, day, item_id, unit, amount FROM logs WHERE day BETWEEN ? AND ?", weekStart(today), today)
      .toArray()
      .map(toEntry);
    const practiced = new Set(
      this.#sql
        .exec<{ day: string }>("SELECT DISTINCT day FROM logs WHERE unit = 'minutes' AND day <= ?", today)
        .toArray()
        .map(({ day }) => day as Day),
    );
    return todayView({ menu: this.menu(), today, entries, practiced, signals: this.#nextSignals(today), partResults: this.#partResults(today) });
  }

  /** 練習ごとの、今日までの区切りの記録。古い順。 */
  #partResults(through: Day): Record<string, PartResult[]> {
    const rows = this.#sql
      .exec<{ day: string; item_id: string; part_id: string; part_score: number | null; part_questions: number }>(
        "SELECT day, item_id, part_id, part_score, part_questions FROM logs WHERE part_id IS NOT NULL AND day <= ? ORDER BY id",
        through,
      )
      .toArray();
    const results: Record<string, PartResult[]> = {};
    for (const { day, item_id, part_id, part_score, part_questions } of rows) {
      (results[item_id] ??= []).push({ day: day as Day, partId: part_id, score: part_score, questions: part_questions });
    }
    return results;
  }

  /** 下のボタンですすめる練習を決めるのに、今日までの帳面から読むもの。 */
  #nextSignals(today: Day): NextSignals {
    const lastDone = this.#sql
      .exec<{ item_id: string; day: string }>("SELECT item_id, MAX(day) AS day FROM logs WHERE day <= ? GROUP BY item_id", today)
      .toArray();
    const [due] = this.#sql
      .exec<{ count: number }>("SELECT COUNT(*) AS count FROM card_reviews WHERE due <= ? AND reviewed_on <> ?", today, today)
      .toArray();
    const [recorded] = this.#sql
      .exec<{ any: string | null; measured: string | null }>(
        "SELECT MAX(day) AS any, MAX(CASE WHEN mode = 'measured' THEN day END) AS measured FROM recordings WHERE day <= ?",
        today,
      )
      .toArray();
    const [corrected] = this.#sql
      .exec<{ feedback: string }>("SELECT feedback FROM recordings WHERE day <= ? AND feedback IS NOT NULL ORDER BY id DESC LIMIT 1", today)
      .toArray();
    return {
      dueCards: due?.count ?? 0,
      lastDone: Object.fromEntries(lastDone.map(({ item_id, day }) => [item_id, day as Day])),
      lastRecorded: (recorded?.any ?? null) as Day | null,
      lastMistake: mostCommonMistake(corrected ? toFeedback(corrected.feedback) : null),
      lastMeasured: (recorded?.measured ?? null) as Day | null,
    };
  }

  /**
   * 記録を 1 件足す。数え方は、今のメニューにあるその練習のもの。教材と感想は、どの練習の記録にも付けられる。
   * 区切りは、その練習の今の区切りのどれかで、点数は区切りの問題の数まで。問題の数も一緒に書く。
   */
  log(today: Day, itemId: string, amount: number, now: number, attached: SourceLog | null = null, partLog: PartLog | null = null): Outcome {
    const item = this.menu().find(({ id }) => id === itemId);
    if (!item) return { refused: "unknownItem" };
    const part = partLog === null ? null : checkPartLog(item.parts, partLog);
    if (part === "unknownPart") return { refused: "unknownPart" };
    if (part === "tooHigh") return { refused: "badRequest" };
    this.#sql.exec(
      `INSERT INTO logs (day, item_id, unit, amount, created_at, source_url, source_memo, difficulty, part_id, part_score, part_questions)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      today,
      itemId,
      item.target.kind,
      amount,
      now,
      attached?.source.url ?? null,
      attached?.source.memo ?? null,
      attached?.difficulty ?? null,
      part?.id ?? null,
      partLog?.score ?? null,
      part?.questions ?? null,
    );
    return { view: this.today(today) };
  }

  /**
   * 英会話の通話のまとめを、練習ごとの記録と、選んだ表現のカードにする。記録は今日の分で、数え方は練習のもの（毎週なら 1 回、毎日なら分）。
   * カードの場面は CALL_SCENE で、帳面にもう同じ英文があるものは飛ばす。記録とカードは一緒に書き、どれかだけにはしない。
   */
  addCallNotes(today: Day, itemIds: readonly string[], minutes: number, cards: readonly CallCard[], now: number): CallNotesOutcome {
    const menu = this.menu();
    const items = itemIds.map((itemId) => menu.find(({ id }) => id === itemId));
    if (items.some((item) => item === undefined)) return { refused: "unknownItem" };
    return this.ctx.storage.transactionSync(() => {
      for (const item of items) if (item) this.log(today, item.id, item.target.kind === "times" ? 1 : minutes, now);
      const drafts = cards.map(({ ja, en }) => ({ scene: CALL_SCENE, ja, en, alt: null, grammar: null, phrase: null, origin: null }));
      const { added, skipped } = this.#addCards(drafts, { jobId: null, level: null }, now);
      return { view: this.today(today), added, skipped };
    });
  }

  /** 教材を付けた記録。新しい順に RECENT_SOURCES まで。`url` があれば、その教材の記録だけ。 */
  sources(url: SourceUrl | null): SourcesView {
    const columns = "SELECT id, day, item_id, source_url, source_memo FROM logs";
    const rows =
      url === null
        ? this.#sql.exec<SourceRow>(`${columns} WHERE source_url IS NOT NULL ORDER BY id DESC LIMIT ?`, RECENT_SOURCES)
        : this.#sql.exec<SourceRow>(`${columns} WHERE source_url = ? ORDER BY id DESC LIMIT ?`, url, RECENT_SOURCES);
    const labels = new Map(this.menu().map(({ id, label }) => [id, label]));
    return {
      entries: rows.toArray().map(({ id, day, item_id, source_url, source_memo }) => ({
        entryId: id,
        day: day as Day,
        itemId: item_id,
        itemLabel: labels.get(item_id) ?? null,
        url: source_url as SourceUrl,
        memo: source_memo,
      })),
    };
  }

  /**
   * その練習の記録に付けた教材を、`through` の日までの記録で、URL ごとにまとめる。最後に付けたのが新しい順に、すべて。
   * メモと感想は、それぞれを付けた、いちばん新しい記録のもの。
   */
  itemSources(itemId: string, through: Day): ItemSourcesView {
    const latest = (column: string) => `(SELECT m.${column} FROM upto m
          WHERE m.item_id = l.item_id AND m.source_url = l.source_url AND m.${column} IS NOT NULL
          ORDER BY m.id DESC LIMIT 1)`;
    const rows = this.#sql.exec<ItemSourceRow>(
      `WITH upto AS (SELECT * FROM logs WHERE day <= ?)
      SELECT l.source_url, COUNT(DISTINCT l.day) AS days, MAX(l.day) AS last_day,
        ${latest("source_memo")} AS source_memo, ${latest("difficulty")} AS difficulty
      FROM upto l WHERE l.item_id = ? AND l.source_url IS NOT NULL
      GROUP BY l.source_url ORDER BY MAX(l.id) DESC`,
      through,
      itemId,
    );
    return {
      sources: rows.toArray().map(({ source_url, source_memo, difficulty, days, last_day }) => ({
        url: source_url as SourceUrl,
        memo: source_memo,
        days,
        lastDay: last_day as Day,
        difficulty: difficulty as Difficulty | null,
      })),
    };
  }

  /**
   * 今日のその練習の、最後の記録を消す。もうない記録なら、何もせずに今の画面を返す。
   * 送り直しても 2 件消えないように、消す記録は番号で受け取る。
   */
  undo(today: Day, entryId: number): Outcome {
    const [entry] = this.#sql.exec<{ day: string; item_id: string }>("SELECT day, item_id FROM logs WHERE id = ?", entryId).toArray();
    if (entry) {
      const isLast = () =>
        this.#sql.exec("SELECT 1 FROM logs WHERE day = ? AND item_id = ? AND id > ?", today, entry.item_id, entryId).toArray()
          .length === 0;
      if (entry.day !== today || !isLast()) return { refused: "notUndoable" };
      this.#sql.exec("DELETE FROM logs WHERE id = ?", entryId);
    }
    return { view: this.today(today) };
  }

  /**
   * 記録を全部消して、メニュー・設定・場面から作ったカードの文だけを残す。消すのは、練習の記録と付けた教材・感想、カードへの答えと
   * 復習の状態（どのカードもまだ出していないカードに戻る）、録音と音・文字にしたもの・添削、録音の間違いから作ったカード、
   * 通して録ったカードの録音と音・文字にしたもの・確かめ、終わった仕事。録音の間違いから作ったカードは、消した録音から
   * 出たもので、その録音を指すので、録音と一緒に消す。確かめで戻したカードは、答えと復習の状態と一緒に、まだ出していないカードに戻る。
   *
   * 録音と確かめの仕事と、教材の候補を探す仕事は、並んでいても動いていても消す。教材の候補は、その仕事の結果にしかないので、
   * 一緒に消える。動いている仕事は、終わったときに #settle が仕事のないことを見て、何も書かず、カードも戻さない。
   * 文を作る仕事は、終わっていなければ残し、作ったカードは帳面に入る。
   * 送り直しても同じ帳面になる。
   */
  async resetRecords(today: Day): Promise<TodayView> {
    this.ctx.storage.transactionSync(() => {
      // 音は録音と確かめを指すので、録音と確かめより先に消す。
      const tables = ["logs", "card_answers", "card_reviews", "recording_audio", "recordings", "card_check_audio", "card_checks"];
      for (const table of tables) this.#sql.exec(`DELETE FROM ${table}`);
      this.#sql.exec("DELETE FROM cards WHERE recording_id IS NOT NULL");
      // 録音に使った絵と外した絵は、録音と一緒に消す。次に見せる絵は残す。
      this.#sql.exec("DELETE FROM pictures WHERE used_at IS NOT NULL");
      this.#sql.exec(
        `DELETE FROM jobs WHERE status IN ('done', 'failed')
           OR kind IN ('transcribeRecording', 'correctRecording', 'transcribeCardCheck', 'judgeCardCheck', 'findMaterials')`,
      );
    });
    await this.#wake();
    return this.today(today);
  }

  menu(): Menu {
    const [row] = this.#sql.exec<{ items: string }>("SELECT items FROM menu WHERE id = 1").toArray();
    return parseMenu(JSON.parse(row?.items ?? "null"));
  }

  /** メニューを丸ごと入れ替える。記録は消さない。 */
  replaceMenu(menu: Menu): Menu {
    this.#sql.exec("UPDATE menu SET items = ? WHERE id = 1", JSON.stringify(menu));
    return menu;
  }

  cardSession(today: Day): CardSession {
    const cards = this.#sql.exec<CardRow>(`SELECT ${CARD_COLUMNS}`).toArray().map(toCardWithState);
    return {
      today,
      ...todayQueue(cards, today),
      cardCount: cards.length,
      job: this.#jobs("SELECT * FROM jobs WHERE kind = 'generateCards' ORDER BY id DESC LIMIT 1").find(isKind("generateCards")) ?? null,
      logTo: itemFor(this.menu(), "cards")?.id ?? null,
      check: this.#latestCheck(),
    };
  }

  /**
   * カードに答える。ないカードには null を返す。今日出す番でないカードへの答えは、わけも含めて何も残さない。
   * もう一度のわけは、その答えの行に残す。答えの行は 1 つのままなので、難しさと文法を選ぶ答えの数は変わらない。
   */
  reviewCard(today: Day, cardId: CardId, reply: CardReply, now: number): CardSession | null {
    const [row] = this.#sql.exec<CardRow>(`SELECT ${CARD_COLUMNS} WHERE c.id = ?`, cardId).toArray();
    if (!row) return null;
    const { result } = reply;
    const next = review(toCardWithState(row).state, result, today, now);
    if (next) {
      this.#sql.exec(
        `INSERT INTO card_reviews (card_id, box, due, reviewed_on, reviewed_at, introduced_on) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (card_id) DO UPDATE SET box = excluded.box, due = excluded.due,
           reviewed_on = excluded.reviewed_on, reviewed_at = excluded.reviewed_at`,
        cardId,
        next.box,
        next.due,
        next.reviewedOn,
        next.reviewedAt,
        next.introducedOn,
      );
      const reason = reply.result === "again" && reply.reason !== null ? JSON.stringify(reply.reason) : null;
      this.#sql.exec(
        "INSERT INTO card_answers (card_id, day, result, answered_at, reason) VALUES (?, ?, ?, ?, ?)",
        cardId,
        today,
        result,
        now,
        reason,
      );
    }
    return this.cardSession(today);
  }

  /**
   * 文を作る仕事を並べて、すぐ返す。まだ終わっていない文を作る仕事があれば、新しく並べずにそれを返す。
   * 今の設定の LLM につなぐ設定が足りなければ、並べずに断る。
   *
   * 難しさは、設定の難しさから始め、その難しさで作ったカードへの答えを見て 1 段ずつ変え、変えたら設定にも書く。
   * 文法は、設定の単元か、文法ごとの答えから選ぶ。単元を決めていなければ、直近の録音の添削で間違いの多い文法を先にする。
   * 直近にカードで言えなかった言い回しは、多いものから MISSED_TO_REUSE まで、作る文で使ってもらう。
   *
   * `replaceUnseen` なら、並べる前に、まだ一度も答えていないカードを捨てる。答えたカードと、録音の間違いから作ったカードは残す。
   * 終わっていない仕事を返すときは、捨てない。
   */
  async generateCards(today: Day, now: number, replaceUnseen = false): Promise<JobOutcome> {
    this.#reconcile(now);
    let [job] = this.#jobs("SELECT * FROM jobs WHERE kind = 'generateCards' AND status IN ('queued', 'running') ORDER BY id LIMIT 1");
    if (!job) {
      const settings = this.settings();
      const { provider, scenes, unit } = settings;
      try {
        this.llmFor(provider);
      } catch (error) {
        if (error instanceof ConfigError) return { refused: "misconfigured", problem: error.message };
        throw error;
      }
      if (replaceUnseen) {
        this.#sql.exec("DELETE FROM cards WHERE recording_id IS NULL AND id NOT IN (SELECT card_id FROM card_reviews)");
      }
      const { level, change } = nextLevel(settings.level, this.#levelAnswers(settings.level));
      if (change !== null) this.replaceSettings({ ...settings, level });
      const recentFrom = addDays(today, 1 - MISTAKE_WINDOW_DAYS);
      const fromBook = unit === null ? this.#bookGrammar(today) : null;
      const weak = unit === null && fromBook === null ? weakGrammar(this.#correctedSince(recentFrom), today) : null;
      const input: GenerateCardsInput = {
        scenes,
        count: CARDS_PER_BATCH,
        level,
        grammar: chooseGrammar(unit ?? fromBook, this.#grammarAnswers(), weak),
        levelChange: change,
        fromMistakes: weak !== null,
        missed: missedRanking(this.#reasonedSince(recentFrom), today)
          .slice(0, MISSED_TO_REUSE)
          .map(({ phrase }) => phrase),
      };
      [job] = this.#jobs(
        "INSERT INTO jobs (kind, status, provider, input, attempts, created_at) VALUES ('generateCards', 'queued', ?, ?, 0, ?) RETURNING *",
        provider,
        JSON.stringify(input),
        now,
      );
    }
    await this.#wake();
    return { job: job ?? expectRow() };
  }

  job(id: JobId): Job | null {
    return this.#jobs("SELECT * FROM jobs WHERE id = ?", id)[0] ?? null;
  }

  /** その練習の教材の候補。教材を付けない練習とメニューにない練習には null。 */
  materials(itemId: string, today: Day): MaterialsView | null {
    if (!this.menu().some(({ id, takesSource }) => id === itemId && takesSource)) return null;
    const searches = this.#searches(itemId);
    const done = searches.find(({ status }) => status === "done");
    const used = new Set(this.#usedSources().map(sourceKey));
    const fresh = done?.status === "done" ? done.result.candidates.filter(({ url }) => !used.has(sourceKey(url))) : [];
    return {
      job: searches[0] ?? null,
      found:
        done?.status === "done"
          ? {
              day: done.input.day,
              level: done.input.level,
              candidates: fresh,
              dropped: done.result.dropped,
              taken: done.result.candidates.length - fresh.length,
            }
          : null,
      ...this.#searchPlan(itemId, today, searches),
    };
  }

  /**
   * 教材の候補を探す仕事を並べて、すぐ返す。`asked` は押して頼んだか。
   * 押したときは searchPlan の canAsk、決まりのときは due のときだけ並べる。決まりで探すときでなければ、並べずに今の候補を返す。
   * 探している途中なら、どちらも並べずに返す。Claude につなぐ設定が足りなければ、並べずに断る。
   *
   * 段階は、前に探したときの段階から、そのあとに付けた感想で 1 段ずつ変える。今の教材は、その練習でいちばん新しく付けた教材。
   */
  async findMaterials(itemId: string, today: Day, now: number, asked: boolean): Promise<MaterialsOutcome> {
    this.#reconcile(now);
    const before = this.materials(itemId, today);
    if (before === null) return { refused: "unknownItem" };
    const open = before.job?.status === "queued" || before.job?.status === "running";
    if (open || !(asked ? before.canAsk : before.due)) {
      return asked && !open ? { refused: "searchedToday" } : { view: before, queued: false };
    }
    try {
      this.webSearch();
      this.llmFor("claude");
    } catch (error) {
      if (error instanceof ConfigError) return { refused: "misconfigured", problem: error.message };
      throw error;
    }
    const last = before.job;
    const feedback: Record<Difficulty, number> = { fast: 0, hard: 0, right: 0, easy: 0, slow: 0 };
    for (const { difficulty, n } of this.#sql.exec<{ difficulty: string; n: number }>(
      "SELECT difficulty, COUNT(*) AS n FROM logs WHERE item_id = ? AND difficulty IS NOT NULL AND created_at > ? GROUP BY difficulty",
      itemId,
      last?.createdAt ?? 0,
    )) {
      if (DIFFICULTIES.includes(difficulty as Difficulty)) feedback[difficulty as Difficulty] = n;
    }
    const { level, change } = nextMaterialLevel(last?.input.level ?? FIRST_LEVEL, feedback);
    const { channels, interests } = this.settings();
    const input: FindMaterialsInput = {
      itemId,
      day: today,
      asked,
      level,
      levelChange: change,
      feedback,
      current: this.#currentSource(itemId, today),
      channels,
      interests,
      used: this.#usedSources(),
    };
    this.#jobs(
      "INSERT INTO jobs (kind, status, provider, input, attempts, created_at) VALUES ('findMaterials', 'queued', 'claude', ?, 0, ?)",
      JSON.stringify(input),
      now,
    );
    await this.#wake();
    return { view: this.materials(itemId, today) ?? expectRow(), queued: true };
  }

  settings(): Settings {
    const [row] = this.#sql.exec<{ value: string }>("SELECT value FROM settings WHERE id = 1").toArray();
    return parseSettings(JSON.parse(row?.value ?? "null"));
  }

  /** 設定を丸ごと入れ替える。並んでいる仕事は、並べたときの設定のまま動く。 */
  replaceSettings(settings: Settings): Settings {
    this.#sql.exec("UPDATE settings SET value = ? WHERE id = 1", JSON.stringify(settings));
    return settings;
  }

  recordings(): RecordingsView {
    const rows = this.#sql
      .exec<RecordingRow>(`SELECT ${RECORDING_COLUMNS} FROM recordings ORDER BY id DESC LIMIT ?`, RECENT_RECORDINGS)
      .toArray();
    return {
      topics: this.settings().topics,
      recent: rows.map((row) => summaryOf(toRecording(row), row.job_id === null ? null : this.job(row.job_id as JobId))),
      logTo: itemFor(this.menu(), "recording")?.id ?? null,
    };
  }

  /**
   * 録音（WAV）を帳面に置き、文字にする仕事を並べて、すぐ返す。測る録音か練習かは、今の設定のお題で決まる。
   * `audio` は入口で確かめた WAV で、`durationMs` はその長さ。`sourceUrl` は、録音に付ける教材。
   */
  async addRecording(
    today: Day,
    topicId: string,
    audio: Uint8Array,
    durationMs: number,
    now: number,
    sourceUrl: SourceUrl | null = null,
    pictureId: PictureId | null = null,
  ): Promise<RecordingOutcome> {
    this.#reconcile(now);
    const topic = this.settings().topics.find(({ id }) => id === topicId);
    if (!topic) return { refused: "unknownTopic" };
    const mode: RecordingMode = topic.measured ? "measured" : "practice";
    // 見せた絵は、画面が送ってくる。今見せている絵（前の絵をもう一度出しているなら、その絵）と違えば断る。
    const shown = topic.picture ? this.#pictureView(now) : null;
    const picture = shown?.picture ?? null;
    if (topic.picture && (picture?.status !== "ready" || (pictureId !== null && pictureId !== picture.id))) return { refused: "noPicture" };
    const repeat = shown?.review != null;
    const id = this.ctx.storage.transactionSync(() => {
      const [row] = this.#sql
        .exec<{ id: number }>(
          `INSERT INTO recordings (day, created_at, topic_id, topic_title, mode, duration_ms, source_url, picture_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
          today,
          now,
          topic.id,
          topic.title,
          mode,
          durationMs,
          sourceUrl,
          picture?.id ?? null,
        )
        .toArray();
      const recordingId = (row ?? expectRow()).id as RecordingId;
      this.#putAudio(AUDIO_TABLES.recording, recordingId, audio);
      this.#enqueueFor(recordingId, "transcribeRecording", "workersAi", now);
      // 前の絵をもう一度説明したなら、もう出さないことにする。新しい絵なら使ったことにし、次の絵を先に描いておく。
      if (picture && repeat) this.#sql.exec("UPDATE pictures SET reviewed_at = ? WHERE id = ?", now, picture.id);
      else if (picture) {
        this.#sql.exec("UPDATE pictures SET used_at = ? WHERE id = ?", now, picture.id);
        this.#drawNext(now);
      }
      return recordingId;
    });
    await this.#wake();
    return { view: this.recording(id) ?? expectRow() };
  }

  /** 録音 1 回と、その仕事。同じお題の前の録音と比べた値も付ける。ない録音には null。 */
  recording(id: RecordingId): RecordingView | null {
    const [row] = this.#sql.exec<RecordingRow>(`SELECT ${RECORDING_COLUMNS} FROM recordings WHERE id = ?`, id).toArray();
    if (!row) return null;
    const recording = toRecording(row);
    const earlier = this.#sql
      .exec<RecordingRow>(
        `SELECT ${RECORDING_COLUMNS} FROM recordings WHERE topic_id = ? AND mode = ? AND id < ? ORDER BY id`,
        row.topic_id,
        row.mode,
        id,
      )
      .toArray()
      .map(toRecording);
    // 同じ絵をもう一度説明した録音は、その絵の前の録音と比べる。
    const samePicture = recording.pictureId === null ? undefined : earlier.findLast(({ pictureId }) => pictureId === recording.pictureId);
    const previous = samePicture ?? earlier.findLast(({ speech }) => speech !== null);
    const [made] = this.#sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM cards WHERE recording_id = ?", id).toArray();
    return {
      recording,
      job: row.job_id === null ? null : this.job(row.job_id as JobId),
      ordinal: recording.mode === "measured" ? earlier.length + 1 : null,
      previous: previous?.speech ? { numbers: previous.speech.numbers, mistakes: mistakesOf(previous) } : null,
      repeatOf: samePicture === undefined ? null : { days: daysSince(samePicture.createdAt, recording.createdAt) },
      cards: made?.n ?? 0,
    };
  }

  /**
   * 失敗した仕事を、もう一度並べる。文字にできなかったなら文字にする仕事、添削できなかったなら今の設定の LLM で添削する仕事。
   * 失敗していなければ何もしないので、送り直しても仕事は増えない。ない録音には null。
   */
  async retryRecording(id: RecordingId, now: number): Promise<RecordingView | null> {
    this.#reconcile(now);
    const view = this.recording(id);
    if (view?.job?.status !== "failed") return view;
    if (view.job.kind === "transcribeRecording") this.#enqueueFor(id, "transcribeRecording", "workersAi", now);
    else this.#enqueueFor(id, "correctRecording", this.#correctorFor(id), now);
    await this.#wake();
    return this.recording(id);
  }

  /**
   * 通して録ったカードの録音（WAV）と、カードごとの時刻を帳面に置き、文字にする仕事を並べて、すぐ返す。
   * カードの文は、置くときの帳面から写す。帳面にないカードは飛ばし、1 枚も残らなければ断る。
   * `audio` は入口で確かめた WAV で、`durationMs` はその長さ。
   */
  async addCardCheck(
    today: Day,
    attempts: readonly CardAttempt[],
    audio: Uint8Array,
    durationMs: number,
    now: number,
  ): Promise<CardCheckOutcome> {
    this.#reconcile(now);
    const known = new Map(
      this.#sql
        .exec<CardRow>(`SELECT ${CARD_COLUMNS} WHERE c.id IN (SELECT value FROM json_each(?))`, JSON.stringify(attempts.map(({ cardId }) => cardId)))
        .toArray()
        .map((row) => [row.id, toCardWithState(row).card]),
    );
    const cards: CheckedCard[] = attempts.flatMap((attempt) => {
      const card = known.get(attempt.cardId);
      return card ? [{ ...attempt, ja: card.ja, en: card.en, alt: card.alt, grammar: card.grammar?.id ?? null }] : [];
    });
    if (cards.length === 0) return { refused: "unknownCard" };
    const id = this.ctx.storage.transactionSync(() => {
      const [row] = this.#sql
        .exec<{ id: number }>(
          "INSERT INTO card_checks (day, created_at, duration_ms, cards) VALUES (?, ?, ?, ?) RETURNING id",
          today,
          now,
          durationMs,
          JSON.stringify(cards),
        )
        .toArray();
      const checkId = (row ?? expectRow()).id as CardCheckId;
      this.#putAudio(AUDIO_TABLES.check, checkId, audio);
      this.#enqueueForCheck(checkId, "transcribeCardCheck", "workersAi", now);
      return checkId;
    });
    await this.#wake();
    return { view: this.cardCheck(id) ?? expectRow() };
  }

  /** 確かめ 1 回と、そのいちばん新しい仕事。ない確かめには null。 */
  cardCheck(id: CardCheckId): CardCheckView | null {
    const [row] = this.#sql.exec<CardCheckRow>(`SELECT ${CARD_CHECK_COLUMNS} FROM card_checks WHERE id = ?`, id).toArray();
    return row ? this.#checkView(row) : null;
  }

  /**
   * 失敗した確かめの仕事を、もう一度並べる。文字にできなかったなら文字にする仕事、確かめられなかったなら今の設定の LLM で
   * 確かめる仕事。失敗していなければ何もしないので、送り直しても仕事は増えない。ない確かめには null。
   */
  async retryCardCheck(id: CardCheckId, now: number): Promise<CardCheckView | null> {
    this.#reconcile(now);
    const view = this.cardCheck(id);
    if (view?.job?.status !== "failed") return view;
    if (view.job.kind === "transcribeCardCheck") this.#enqueueForCheck(id, "transcribeCardCheck", "workersAi", now);
    else this.#enqueueForCheck(id, "judgeCardCheck", this.settings().provider, now);
    await this.#wake();
    return this.cardCheck(id);
  }

  /**
   * 日報に載せる `day` の練習。`today` は本当の今日で、記録のない日を「まだ」か「お休み」かに分ける。
   * 数は `day` までの記録から出すので、あとの日に記録しても変わらない。目標と練習の名前だけは、今のメニューから出す。
   */
  report(day: Day, today: Day): Report {
    const [cards] = this.#sql
      .exec<{ answered: number; said: number }>(
        `SELECT COUNT(DISTINCT card_id) AS answered, COUNT(DISTINCT CASE WHEN result = 'said' THEN card_id END) AS said
        FROM card_answers WHERE day = ?`,
        day,
      )
      .toArray();
    const sourced = this.#sql
      .exec<{ item_id: string; source_url: string }>(
        "SELECT item_id, source_url FROM logs WHERE day = ? AND source_url IS NOT NULL GROUP BY item_id, source_url ORDER BY MAX(id) DESC",
        day,
      )
      .toArray();
    return reportOf({
      today,
      view: this.today(day),
      cards: cards ?? { answered: 0, said: 0 },
      measured: this.#sql
        .exec<RecordingRow>(`SELECT ${RECORDING_COLUMNS} FROM recordings WHERE day = ? AND mode = 'measured' ORDER BY id`, day)
        .toArray()
        .map(toRecording),
      sourced: sourced.map(({ item_id, source_url }) => ({
        itemId: item_id,
        url: source_url as SourceUrl,
        used: this.itemSources(item_id, day).sources,
      })),
      sessions: new Map(
        this.#sql
          .exec<{ item_id: string; n: number }>("SELECT item_id, COUNT(*) AS n FROM logs WHERE day = ? GROUP BY item_id", day)
          .toArray()
          .map(({ item_id, n }) => [item_id, n]),
      ),
    });
  }

  history(today: Day): HistoryView {
    const minutes = this.#sql
      .exec<{ day: string; minutes: number }>(
        "SELECT day, SUM(amount) AS minutes FROM logs WHERE unit = 'minutes' AND day BETWEEN ? AND ? GROUP BY day",
        addDays(today, 1 - HISTORY_DAYS),
        today,
      )
      .toArray();
    const measured = this.#sql
      .exec<RecordingRow>(`SELECT ${RECORDING_COLUMNS} FROM recordings WHERE mode = 'measured' AND numbers IS NOT NULL`)
      .toArray()
      .map(toRecording);
    return historyView({
      today,
      menu: this.menu(),
      topics: this.settings().topics,
      minutes: new Map(minutes.map(({ day, minutes }) => [day as Day, minutes])),
      measured,
      corrected: this.#correctedSince(addDays(today, 1 - 2 * MISTAKE_WINDOW_DAYS)),
      // 間違いを数えるのに要るのは日と判定だけ。文字にした語は読まない。
      checks: this.#sql
        .exec<{ day: string; verdicts: string }>(
          "SELECT day, verdicts FROM card_checks WHERE verdicts IS NOT NULL AND day >= ?",
          addDays(today, 1 - 2 * MISTAKE_WINDOW_DAYS),
        )
        .toArray()
        .map(({ day, verdicts }) => ({ day: day as Day, verdicts: JSON.parse(verdicts) })),
      reasoned: this.#reasonedSince(addDays(today, 1 - MISTAKE_WINDOW_DAYS)),
    });
  }

  /** 止まった仕事を片付け、並んだ仕事を 1 つ動かす。次に起きる時刻は、終わったあとの仕事の状態から決め直す。 */
  /** 画面が端末を登録するときに使う、送り主の公開鍵。通知を使わない設定なら null。 */
  pushKey(): string | null {
    return readPushConfig(this.env)?.publicKey ?? null;
  }

  /** 端末を通知の送り先にする。同じ送り先なら、鍵を新しいものに替える。 */
  subscribe(target: PushSubscription, now: number): void {
    this.#sql.exec(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`,
      target.endpoint,
      target.p256dh,
      target.auth,
      now,
    );
  }

  /** 端末を送り先から外す。知らない送り先なら、何もしない。 */
  unsubscribe(endpoint: string): void {
    this.#sql.exec("DELETE FROM push_subscriptions WHERE endpoint = ?", endpoint);
  }

  /** 「試しに送る」。今日の目標に届いていても、その端末にだけ送る。 */
  async testPush(endpoint: string, today: Day, now: number): Promise<TestPushOutcome> {
    const keys = readPushConfig(this.env);
    if (keys === null) return { refused: "pushOff" };
    const [target] = this.#subscriptions().filter((row) => row.endpoint === endpoint);
    if (target === undefined) return { refused: "notSubscribed" };
    const result = await this.#push(target, testReminderOf(this.today(today)), now);
    return { result: result.kind };
  }

  /**
   * cron が 5 分ごとに呼ぶ。今送る時刻があれば、その時刻を扱ったと書いてから、目標に届いていなければ、全部の端末に送る。
   * 書いてから送るので、送っている間にもう一度呼ばれても、2 度は送らない。届かなかった端末にも送り直さない。
   */
  async remind(day: Day, time: ClockTime, now: number): Promise<void> {
    const keys = readPushConfig(this.env);
    if (keys === null) return;
    this.#sql.exec("DELETE FROM reminders_sent WHERE day < ?", addDays(day, -KEEP_SENT_DAYS));
    const sent = new Set(
      this.#sql
        .exec<{ time: string }>("SELECT time FROM reminders_sent WHERE day = ?", day)
        .toArray()
        .map((row) => row.time as ClockTime),
    );
    const due = dueReminder(this.settings().reminders, sent, time);
    if (due === null) return;
    this.#sql.exec("INSERT OR IGNORE INTO reminders_sent (day, time) VALUES (?, ?)", day, due);
    const message = reminderOf(this.today(day));
    if (message === null) return;
    await Promise.all(this.#subscriptions().map((target) => this.#push(target, message, now)));
  }

  #subscriptions(): PushSubscription[] {
    return this.#sql.exec<{ endpoint: string; p256dh: string; auth: string }>("SELECT endpoint, p256dh, auth FROM push_subscriptions").toArray().map((row) => ({ ...row }));
  }

  /** 1 つの端末に送る。送り先が消えていたら、帳面からも消す。 */
  async #push(target: PushSubscription, message: ReminderMessage, now: number): Promise<PushResult> {
    const keys = readPushConfig(this.env);
    if (keys === null) return { kind: "failed", status: null };
    const result = await sendPush(target, message, keys, now, { topic: message.tag, fetch: this.pushFetcher() });
    if (result.kind === "gone") this.unsubscribe(target.endpoint);
    if (result.kind === "failed") console.warn(`Couldn't send a notification: ${result.status ?? "no answer"}`);
    return result;
  }

  /** 通知を push サービスに送る口。手元の入口（dev.ts）は、これを差し替えて偽の push サービスに送る。 */
  protected pushFetcher(): typeof fetch {
    return (input, init) => fetch(input, init);
  }

  override async alarm(): Promise<void> {
    this.#reconcile(Date.now());
    const job = this.#claim(Date.now());
    if (job) {
      // 動かしている間に帳面が止まっても、止まったと見る時刻に起きるようにしておく。
      await this.#wake();
      await this.#run(job);
    }
    await this.#wake();
  }

  /** 仕事が頼む LLM。設定が足りなければ ConfigError。手元の入口（dev.ts）は、これを差し替えて偽の LLM に送る。 */
  protected llmFor(provider: ProviderName): Llm {
    return connect(provider, this.env);
  }

  /** 教材の候補を Web で探す Claude。設定が足りなければ ConfigError。手元の入口（dev.ts）は、これを差し替えて偽の LLM に送る。 */
  protected webSearch(): WebSearch {
    return claudeSearch(readClaudeConfig(this.env), (url, init) => fetch(url, init));
  }

  /** 教材の候補のリンクを確かめる口。手元の入口（dev.ts）は、これを差し替えて偽の oEmbed とサイトに送る。 */
  protected linkFetcher(): Send {
    return (url, init) => fetch(url, init);
  }

  /** 次に説明する絵。外していない絵がなければ、次の絵を描き始める。 */
  async currentPicture(now: number): Promise<PictureView> {
    this.#reconcile(now);
    if (this.#currentPictureRow() === null) {
      this.ctx.storage.transactionSync(() => this.#drawNext(now));
      await this.#wake();
    }
    return this.#pictureView(now);
  }

  /** 「新しい絵にする」。もう一度出していた前の絵を、もう出さないことにし、新しい絵を見せる。 */
  skipReview(now: number): PictureView {
    const review = this.#reviewNow(now);
    if (review !== null) this.#sql.exec("UPDATE pictures SET reviewed_at = ? WHERE id = ?", now, review);
    return this.#pictureView(now);
  }

  /** 「別の絵にする」。今の絵を外して、次の絵を描き始める。 */
  async skipPicture(now: number): Promise<PictureView> {
    this.#reconcile(now);
    this.ctx.storage.transactionSync(() => {
      const current = this.#currentPictureRow();
      if (current) this.#sql.exec("UPDATE pictures SET used_at = ? WHERE id = ?", now, current.id);
      this.#drawNext(now);
    });
    await this.#wake();
    return this.#pictureView(now);
  }

  /** 絵のバイト。ないか、描けていないか、古くて消した絵なら null。 */
  pictureImage(id: PictureId): Painting | null {
    const [row] = this.#sql
      .exec<{ media_type: string | null; image: ArrayBuffer | null }>("SELECT media_type, image FROM pictures WHERE id = ?", id)
      .toArray();
    if (!row?.image || (row.media_type !== "image/jpeg" && row.media_type !== "image/png")) return null;
    return { bytes: new Uint8Array(row.image), mediaType: row.media_type };
  }

  #currentPictureRow(): (Picture & { readonly jobId: number | null }) | null {
    const [row] = this.#sql
      .exec<{ id: number; scene: string; status: string; created_at: number; job_id: number | null }>(
        "SELECT id, scene, status, created_at, job_id FROM pictures WHERE used_at IS NULL ORDER BY id DESC LIMIT 1",
      )
      .toArray();
    if (!row) return null;
    return { id: row.id as PictureId, scene: row.scene, status: row.status as Picture["status"], createdAt: row.created_at, jobId: row.job_id };
  }

  /**
   * 次に見せる絵。前の絵をもう一度出すときは、その絵と、前の録音のこと。ほかは、外していないいちばん新しい絵。
   */
  #pictureView(now: number): PictureView {
    const review = this.#reviewNow(now);
    if (review !== null) {
      const [picture] = this.#sql
        .exec<{ id: number; scene: string; created_at: number; used_at: number }>("SELECT id, scene, created_at, used_at FROM pictures WHERE id = ?", review)
        .toArray();
      const [last] = this.#sql
        .exec<{ id: number; feedback: string | null }>("SELECT id, feedback FROM recordings WHERE picture_id = ? ORDER BY id DESC LIMIT 1", review)
        .toArray();
      if (picture && last) {
        return {
          picture: { id: picture.id as PictureId, scene: picture.scene, status: "ready", createdAt: picture.created_at },
          job: null,
          review: {
            recordingId: last.id as RecordingId,
            days: daysSince(picture.used_at, now),
            missed: (last.feedback === null ? null : toFeedback(last.feedback))?.missed ?? [],
          },
        };
      }
    }
    const row = this.#currentPictureRow();
    if (!row) return { picture: null, job: null, review: null };
    const { jobId, ...picture } = row;
    return { picture, job: jobId === null ? null : this.job(jobId as JobId), review: null };
  }

  /**
   * 今もう一度出す前の絵。録音に使い、まだもう一度出していない（飛ばしてもいない）、絵の残っている絵から選ぶ。
   * 新しい絵を数えるのは、最後にもう一度出した（か飛ばした）時刻より後の、絵のお題の録音。
   */
  #reviewNow(now: number): PictureId | null {
    const candidates = this.#sql
      .exec<{ id: number; used_at: number }>(
        `SELECT id, used_at FROM pictures p
         WHERE reviewed_at IS NULL AND image IS NOT NULL AND used_at IS NOT NULL
           AND EXISTS (SELECT 1 FROM recordings r WHERE r.picture_id = p.id)`,
      )
      .toArray()
      .map(({ id, used_at }) => ({ pictureId: id as PictureId, usedAt: used_at }));
    if (candidates.length === 0) return null;
    const [since] = this.#sql
      .exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM recordings WHERE picture_id IS NOT NULL AND created_at > (SELECT COALESCE(MAX(reviewed_at), 0) FROM pictures)",
      )
      .toArray();
    return dueReview(candidates, since?.n ?? 0, now);
  }

  /** 次の絵の行を作り、描く仕事を並べる。場面は、いちばん長く描いていないもの。トランザクションの中で呼ぶ。 */
  #drawNext(now: number): void {
    const drawn = new Map(
      this.#sql
        .exec<{ scene: string; at: number }>("SELECT scene, MAX(created_at) AS at FROM pictures GROUP BY scene")
        .toArray()
        .map(({ scene, at }) => [scene, at]),
    );
    const scene = nextScene(this.settings().pictureScenes, drawn);
    const [row] = this.#sql
      .exec<{ id: number }>("INSERT INTO pictures (scene, created_at, status) VALUES (?, ?, 'drawing') RETURNING id", scene, now)
      .toArray();
    const pictureId = (row ?? expectRow()).id;
    const [job] = this.#jobs(
      "INSERT INTO jobs (kind, status, provider, input, attempts, created_at) VALUES ('drawPicture', 'queued', 'workersAi', ?, 0, ?) RETURNING *",
      JSON.stringify({ pictureId }),
      now,
    );
    this.#sql.exec("UPDATE pictures SET job_id = ? WHERE id = ?", (job ?? expectRow()).id, pictureId);
  }

  /** 絵を描く。描けたら、同じトランザクションで絵を置き、KEEP_PICTURES より古い絵のバイトを消す。 */
  async #drawPicture(job: JobOf<"drawPicture">): Promise<void> {
    const { pictureId } = job.input;
    const [row] = this.#sql.exec<{ scene: string }>("SELECT scene FROM pictures WHERE id = ?", pictureId).toArray();
    try {
      if (!row) throw new JobFailure("badOutput", `Picture ${pictureId} is gone`);
      const { bytes, mediaType } = await this.painter().paint(picturePrompt(row.scene));
      this.#settle(job, () => {
        this.#sql.exec("UPDATE pictures SET status = 'ready', media_type = ?, image = ? WHERE id = ?", mediaType, bytes, pictureId);
        // 新しい KEEP_PICTURES 枚と、もう一度説明するのを待っている絵のほかは、絵のバイトを消す。
        this.#sql.exec(
          `UPDATE pictures SET image = NULL
           WHERE image IS NOT NULL
             AND id NOT IN (SELECT id FROM pictures WHERE image IS NOT NULL ORDER BY id DESC LIMIT ?)
             AND NOT (reviewed_at IS NULL AND used_at > ? AND EXISTS (SELECT 1 FROM recordings r WHERE r.picture_id = pictures.id))`,
          KEEP_PICTURES,
          Date.now() - REVIEW_WINDOW_DAYS * 86_400_000,
        );
        return { type: "succeed", at: Date.now(), result: { bytes: bytes.length } };
      });
    } catch (error) {
      this.#settle(job, () => {
        this.#sql.exec("UPDATE pictures SET status = 'failed' WHERE id = ?", pictureId);
        return { type: "fail", at: Date.now(), error: jobErrorOf(error) };
      });
    }
  }

  /** 絵を描くもの。設定が足りなければ ConfigError。手元の入口（dev.ts）は、これを差し替えて偽の FLUX に送る。 */
  protected painter(): Painter {
    return connectPainter(this.env);
  }

  /** 録音を文字にするもの。設定が足りなければ ConfigError。手元の入口（dev.ts）は、これを差し替えて偽の whisper に送る。 */
  protected transcriber(): Transcriber {
    return connectTranscriber(this.env);
  }

  /**
   * 今の難しさで作り続けているカードへの答え。古い順。
   * ほかの難しさで作った最後のカードより後のカードだけを見るので、難しさを選び直したり変えたりすると、
   * 新しい難しさで作ったカードの答えから数え直す。前に同じ難しさだったころの答えは数えない。
   * 録音の間違いから作ったカードは、難しさを決めて作ったものではないので、区切りにも答えにも数えない。
   */
  #levelAnswers(level: Level): CardAnswer[] {
    return this.#sql
      .exec<AnswerRow>(
        `SELECT a.card_id, a.day, a.result FROM card_answers a JOIN cards c ON c.id = a.card_id
         WHERE c.recording_id IS NULL
           AND a.card_id > (SELECT COALESCE(MAX(id), 0) FROM cards WHERE recording_id IS NULL AND level IS NOT ?)
         ORDER BY a.id DESC LIMIT ?`,
        level,
        LEVEL_ANSWERS,
      )
      .toArray()
      .reverse()
      .map(toAnswer);
  }

  /** 区切りを終えたばかりの、区切りの文法（recentGrammar）。どの練習の区切りも見る。 */
  #bookGrammar(today: Day): GrammarId | null {
    const results = this.#partResults(today);
    const found = this.menu().flatMap((item) => {
      const grammar = recentGrammar(item.parts, results[item.id] ?? [], today);
      return grammar === null ? [] : [grammar];
    });
    return found[0] ?? null;
  }

  /** 文法の付いたカードへの、すべての答え。古い順。文法ごとに最近の答えを見るので、全部読む。 */
  #grammarAnswers(): GrammarAnswer[] {
    return this.#sql
      .exec<AnswerRow & { grammar: string | null }>(
        "SELECT a.card_id, a.day, a.result, c.grammar FROM card_answers a JOIN cards c ON c.id = a.card_id ORDER BY a.id",
      )
      .toArray()
      .flatMap((row) => (isGrammarId(row.grammar) ? [{ ...toAnswer(row), grammar: row.grammar }] : []));
  }

  /** `from` の日からの、わけを付けたもう一度。古い順。 */
  #reasonedSince(from: Day): ReasonedAnswer[] {
    return this.#sql
      .exec<{ day: string; reason: string }>("SELECT day, reason FROM card_answers WHERE reason IS NOT NULL AND day >= ? ORDER BY id", from)
      .toArray()
      .map(({ day, reason }) => ({ day: day as Day, reason: JSON.parse(reason) }));
  }

  /** `from` の日からの、添削した録音。古い順。 */
  #correctedSince(from: Day): Recording[] {
    return this.#sql
      .exec<RecordingRow>(`SELECT ${RECORDING_COLUMNS} FROM recordings WHERE feedback IS NOT NULL AND day >= ? ORDER BY id`, from)
      .toArray()
      .map(toRecording);
  }

  /** その練習の、前の探し。新しい順に PAST_SEARCHES まで。 */
  #searches(itemId: string): JobOf<"findMaterials">[] {
    return this.#jobs(
      "SELECT * FROM jobs WHERE kind = 'findMaterials' AND json_extract(input, '$.itemId') = ? ORDER BY id DESC LIMIT ?",
      itemId,
      PAST_SEARCHES,
    ).filter(isKind("findMaterials"));
  }

  #searchPlan(itemId: string, today: Day, searches: readonly JobOf<"findMaterials">[]): SearchPlan {
    const past = searches.map(
      ({ status, input }): PastSearch => ({ day: input.day, status: status === "queued" || status === "running" ? "open" : status, current: input.current }),
    );
    return searchPlan(past, this.#currentSource(itemId, today), today);
  }

  /** その練習で、いちばん新しく記録に付けた教材と、付けた日の数。 */
  #currentSource(itemId: string, today: Day): CurrentSource | null {
    const [latest] = this.itemSources(itemId, today).sources;
    return latest ? { url: latest.url, memo: latest.memo, days: latest.days } : null;
  }

  /** どの練習かによらず、記録に付けた教材。最後に付けたのが新しい順に USED_SOURCES まで。 */
  #usedSources(): SourceUrl[] {
    return this.#sql
      .exec<{ source_url: string }>(
        "SELECT source_url FROM logs WHERE source_url IS NOT NULL GROUP BY source_url ORDER BY MAX(id) DESC LIMIT ?",
        USED_SOURCES,
      )
      .toArray()
      .map(({ source_url }) => source_url as SourceUrl);
  }

  /** 動かしたまま時間が過ぎた仕事を、並べ直すか失敗にする。 */
  #reconcile(now: number): void {
    for (const job of this.#openJobs()) if (isStale(job, now)) this.#save(advance(job, { type: "timeOut", at: now }));
  }

  /** いちばん古い並んだ仕事を、動かしている状態にして返す。 */
  #claim(now: number): Job | null {
    const queued = this.#openJobs().find(({ status }) => status === "queued");
    if (!queued) return null;
    const running = advance(queued, { type: "start", at: now });
    this.#save(running);
    return running;
  }

  async #run(job: Job): Promise<void> {
    switch (job.kind) {
      case "generateCards":
        return this.#generateCards(job);
      case "transcribeRecording":
        return this.#transcribe(job);
      case "correctRecording":
        return this.#correct(job);
      case "transcribeCardCheck":
        return this.#transcribeCheck(job);
      case "judgeCardCheck":
        return this.#judgeCheck(job);
      case "findMaterials":
        return this.#findMaterials(job);
      case "drawPicture":
        return this.#drawPicture(job);
    }
  }

  /**
   * 教材の候補を探す。Claude に Web で調べてもらい、調べた文から候補を JSON で抜き出してもらってから、リンクを確かめる。
   * 候補から外す教材は、動かすときの帳面の記録から決める。確かめられた候補が 1 本もなくても、仕事は済んだことにする。
   */
  async #findMaterials(job: JobOf<"findMaterials">): Promise<void> {
    const { level } = job.input;
    try {
      const notes = await this.webSearch().search(searchRequest(job.input));
      const parsed = parseCandidateDrafts(await this.llmFor(job.provider).complete(extractRequest(notes, level)), level);
      const { candidates, dropped } = await checkCandidates(parsed.drafts, this.#usedSources(), this.linkFetcher());
      this.#settle(job, () => ({
        type: "succeed",
        at: Date.now(),
        result: { candidates, dropped: parsed.dropped + dropped, searches: notes.searches },
      }));
    } catch (error) {
      this.#settle(job, () => ({ type: "fail", at: Date.now(), error: jobErrorOf(error) }));
    }
  }

  async #generateCards(job: JobOf<"generateCards">): Promise<void> {
    try {
      const avoid = this.#sql
        .exec<{ en: string }>("SELECT en FROM cards ORDER BY id DESC LIMIT ?", AVOID_RECENT)
        .toArray()
        .map(({ en }) => en);
      const text = await this.llmFor(job.provider).complete(cardRequest(job.input, avoid));
      const drafts = parseCardDrafts(text, job.input);
      this.#settle(job, () => {
        const result = this.#addCards(drafts, { jobId: job.id, level: job.input.level }, Date.now());
        if (result.added > 0) return { type: "succeed", at: Date.now(), result };
        const detail = `All ${result.skipped} sentences were already in the notebook`;
        return { type: "fail", at: Date.now(), error: { reason: "duplicates", detail } };
      });
    } catch (error) {
      this.#settle(job, () => ({ type: "fail", at: Date.now(), error: jobErrorOf(error) }));
    }
  }

  /**
   * 録音を文字にして、数を数える。文字にできたら音を消し、同じトランザクションで添削する仕事を並べる。
   * 添削は、文字にできたときの設定の LLM に頼む。固有名詞は、文字にするときの設定のものを whisper に渡す。
   */
  async #transcribe(job: JobOf<"transcribeRecording">): Promise<void> {
    const { recordingId } = job.input;
    try {
      const audio = parseWav(this.#audio(AUDIO_TABLES.recording, recordingId));
      const { text, words } = await this.transcriber().transcribe(audio, this.settings().terms);
      const numbers: SpeechNumbers = measureSpeech(words);
      if (numbers.words === 0) throw new JobFailure("noSpeech", "No words were recognized in the recording");
      this.#settle(job, () => {
        this.#sql.exec(
          "UPDATE recordings SET transcript = ?, words = ?, numbers = ? WHERE id = ?",
          text,
          JSON.stringify(words),
          JSON.stringify(numbers),
          recordingId,
        );
        this.#sql.exec("DELETE FROM recording_audio WHERE recording_id = ?", recordingId);
        this.#enqueueFor(recordingId, "correctRecording", this.#correctorFor(recordingId), Date.now());
        return { type: "succeed", at: Date.now(), result: numbers };
      });
    } catch (error) {
      this.#settle(job, () => ({ type: "fail", at: Date.now(), error: jobErrorOf(error) }));
    }
  }

  /**
   * 文字にした録音を添削する。添削を書くのと同じトランザクションで、間違いからカードを CARDS_PER_RECORDING 枚まで作る。
   * 添削の仕事は、終わったら並べ直さないので、同じ録音からカードを 2 度作らない。
   */
  async #correct(job: JobOf<"correctRecording">): Promise<void> {
    const { recordingId } = job.input;
    try {
      const [row] = this.#sql
        .exec<{ topic_title: string; transcript: string | null; picture_id: number | null }>(
          "SELECT topic_title, transcript, picture_id FROM recordings WHERE id = ?",
          recordingId,
        )
        .toArray();
      if (!row?.transcript) throw new Error(`Recording ${recordingId} has no transcript to correct`);
      // 絵を説明する録音は、絵も見せる。古くて絵を消していたら、絵なしで添削する。
      const painting = row.picture_id === null ? null : this.pictureImage(row.picture_id as PictureId);
      const image = painting === null ? undefined : { mediaType: painting.mediaType, base64: toBase64(painting.bytes) };
      // 同じ絵の前の録音で言わなかったものがあれば、今回言えたかも確かめてもらう。
      const [before] =
        row.picture_id === null
          ? []
          : this.#sql
              .exec<{ feedback: string | null }>("SELECT feedback FROM recordings WHERE picture_id = ? AND id < ? ORDER BY id DESC LIMIT 1", row.picture_id, recordingId)
              .toArray();
      const earlierMissed = (before?.feedback ? toFeedback(before.feedback) : null)?.missed ?? [];
      const request = correctionRequest(row.topic_title, row.transcript, this.settings().terms, image, earlierMissed);
      const feedback: Feedback = parseFeedback(await this.llmFor(job.provider).complete(request), earlierMissed);
      this.#settle(job, () => {
        this.#sql.exec("UPDATE recordings SET feedback = ? WHERE id = ?", JSON.stringify(feedback), recordingId);
        const drafts = mistakeDrafts({ id: recordingId, topicTitle: row.topic_title }, feedback.mistakes);
        this.#addCards(drafts, { jobId: job.id, level: null }, Date.now(), CARDS_PER_RECORDING);
        return { type: "succeed", at: Date.now(), result: { mistakes: feedback.mistakes.length } };
      });
    } catch (error) {
      this.#settle(job, () => ({ type: "fail", at: Date.now(), error: jobErrorOf(error) }));
    }
  }

  /**
   * 通して録ったカードの録音を文字にする。文字にできたら音を消し、同じトランザクションで確かめる仕事を並べる。
   * 確かめは、文字にできたときの設定の LLM に頼む。
   */
  async #transcribeCheck(job: JobOf<"transcribeCardCheck">): Promise<void> {
    const { checkId } = job.input;
    try {
      const { words } = await this.transcriber().transcribe(parseWav(this.#audio(AUDIO_TABLES.check, checkId)), this.settings().terms);
      const spoken = measureSpeech(words).words;
      if (spoken === 0) throw new JobFailure("noSpeech", "No words were recognized in the recording");
      this.#settle(job, () => {
        this.#sql.exec("UPDATE card_checks SET words = ? WHERE id = ?", JSON.stringify(words), checkId);
        this.#sql.exec("DELETE FROM card_check_audio WHERE check_id = ?", checkId);
        this.#enqueueForCheck(checkId, "judgeCardCheck", this.settings().provider, Date.now());
        return { type: "succeed", at: Date.now(), result: { words: spoken } };
      });
    } catch (error) {
      this.#settle(job, () => ({ type: "fail", at: Date.now(), error: jobErrorOf(error) }));
    }
  }

  /**
   * 文字にした語をカードごとに分け、何か聞き取れたカードだけを、まとめて 1 回で LLM に確かめてもらう。
   * 何も聞き取れなかったカードは、LLM に頼まずに「言っていない」にする。
   * 判定を書くのと同じトランザクションで、言えたにしたのに意味がずれたか文法を間違えたカードを、もう一度に戻す（#returnCard）。
   * 確かめる仕事は、終わったら並べ直さないので、同じカードを 2 度戻さない。
   */
  async #judgeCheck(job: JobOf<"judgeCardCheck">): Promise<void> {
    const { checkId } = job.input;
    try {
      const [row] = this.#sql.exec<CardCheckRow>(`SELECT ${CARD_CHECK_COLUMNS} FROM card_checks WHERE id = ?`, checkId).toArray();
      if (!row?.words) throw new Error(`Card check ${checkId} has no words to judge`);
      const check = toCardCheck(row);
      const words: TimedWord[] = JSON.parse(row.words);
      const heard = heardPerCard(words, check.cards);
      const items: JudgeItem[] = check.cards.flatMap((card, i) => (heard[i] ? [{ card, said: heard[i] }] : []));
      const judged = items.length === 0 ? [] : parseJudgments(await this.llmFor(job.provider).complete(judgeRequest(items)), items);
      let next = 0;
      const judgments = check.cards.map((_, i): Judgment => (heard[i] ? judged[next++] : undefined) ?? { verdict: "not-said", said: "" });
      this.#settle(job, () => {
        const verdicts: CardVerdict[] = judgments.map((judgment, i) => {
          const card = check.cards[i];
          return { ...judgment, returned: card !== undefined && overturns(card.result, judgment) && this.#returnCard(check, card.cardId) };
        });
        this.#sql.exec("UPDATE card_checks SET verdicts = ? WHERE id = ?", JSON.stringify(verdicts), checkId);
        const returned = verdicts.filter(({ returned }) => returned).length;
        return { type: "succeed", at: Date.now(), result: { judged: verdicts.length, returned } };
      });
    } catch (error) {
      this.#settle(job, () => ({ type: "fail", at: Date.now(), error: jobErrorOf(error) }));
    }
  }

  /**
   * 確かめで間違いの見つかった、言えたにしたカードを、その回にもう一度を押したのと同じにする。
   * - その回の「言えた」の答えを「もう一度」に書き換える。答えを足さないので、難しさと文法を選ぶ答えの数は変わらない。
   * - 復習の状態がその回の答えのままなら、1 の箱に戻し、その回の日から出す。その日なら、今日の残りの後ろにまた出る。
   *   そのあとにもう答えたカードは、あとの答えのままにする。
   * 戻したら true。
   */
  #returnCard({ day, createdAt, durationMs }: CardCheck, cardId: CardId): boolean {
    const from = createdAt - durationMs - CHECK_ANSWER_SLACK_MS;
    this.#sql.exec(
      `UPDATE card_answers SET result = 'again' WHERE id = (
         SELECT id FROM card_answers WHERE card_id = ? AND result = 'said' AND answered_at BETWEEN ? AND ? ORDER BY id DESC LIMIT 1)`,
      cardId,
      from,
      createdAt,
    );
    return (
      this.#sql
        .exec("UPDATE card_reviews SET box = 1, due = ? WHERE card_id = ? AND reviewed_at BETWEEN ? AND ? RETURNING card_id", day, cardId, from, createdAt)
        .toArray().length > 0
    );
  }

  #latestCheck(): CardCheckSummary | null {
    const [row] = this.#sql.exec<CardCheckRow>(`SELECT ${CARD_CHECK_COLUMNS} FROM card_checks ORDER BY id DESC LIMIT 1`).toArray();
    return row ? summaryOfCheck(this.#checkView(row)) : null;
  }

  #checkView(row: CardCheckRow): CardCheckView {
    return { check: toCardCheck(row), job: row.job_id === null ? null : this.job(row.job_id as JobId) };
  }

  /** 音を AUDIO_PIECE_BYTES ごとに切って置く。 */
  #putAudio({ table, owner }: AudioTable, id: number, audio: Uint8Array): void {
    for (let seq = 0; seq * AUDIO_PIECE_BYTES < audio.length; seq++) {
      const piece = audio.slice(seq * AUDIO_PIECE_BYTES, (seq + 1) * AUDIO_PIECE_BYTES);
      this.#sql.exec(`INSERT INTO ${table} (${owner}, seq, data) VALUES (?, ?, ?)`, id, seq, piece.buffer);
    }
  }

  /** 切って置いた音を、つないで返す。 */
  #audio({ table, owner }: AudioTable, id: number): Uint8Array {
    const pieces = this.#sql
      .exec<{ data: ArrayBuffer }>(`SELECT data FROM ${table} WHERE ${owner} = ? ORDER BY seq`, id)
      .toArray()
      .map(({ data }) => new Uint8Array(data));
    const audio = new Uint8Array(pieces.reduce((length, piece) => length + piece.length, 0));
    pieces.reduce((at, piece) => (audio.set(piece, at), at + piece.length), 0);
    return audio;
  }

  /**
   * 動かした回の仕事を終える。止まったと見て並べ直されたり失敗にされたりしていれば、何もしない。
   * 終わりの状態と、そのときに書くもの（カード、文字にした録音、添削）は、1 つのトランザクションで書く。
   */
  #settle<K extends JobKind>(job: JobOf<K>, decide: () => JobEvent<K>): void {
    this.ctx.storage.transactionSync(() => {
      const current = this.job(job.id);
      if (current?.kind !== job.kind || current.status !== "running" || current.attempts !== job.attempts) return;
      this.#save(advance(current as JobOf<K>, decide()));
    });
  }

  /** 録音を添削する LLM。絵を説明する録音は、絵を見られる Claude。ほかは設定の LLM。 */
  #correctorFor(recordingId: RecordingId): ProviderName {
    const [row] = this.#sql.exec<{ picture_id: number | null }>("SELECT picture_id FROM recordings WHERE id = ?", recordingId).toArray();
    return row?.picture_id === null || row === undefined ? this.settings().provider : "claude";
  }

  /** 録音の仕事を並べ、録音のいちばん新しい仕事にする。 */
  #enqueueFor(recordingId: RecordingId, kind: "transcribeRecording" | "correctRecording", provider: string, now: number): void {
    const [job] = this.#jobs(
      "INSERT INTO jobs (kind, status, provider, input, attempts, created_at) VALUES (?, 'queued', ?, ?, 0, ?) RETURNING *",
      kind,
      provider,
      JSON.stringify({ recordingId }),
      now,
    );
    this.#sql.exec("UPDATE recordings SET job_id = ? WHERE id = ?", (job ?? expectRow()).id, recordingId);
  }

  /** 確かめの仕事を並べ、確かめのいちばん新しい仕事にする。 */
  #enqueueForCheck(checkId: CardCheckId, kind: "transcribeCardCheck" | "judgeCardCheck", provider: string, now: number): void {
    const [job] = this.#jobs(
      "INSERT INTO jobs (kind, status, provider, input, attempts, created_at) VALUES (?, 'queued', ?, ?, 0, ?) RETURNING *",
      kind,
      provider,
      JSON.stringify({ checkId }),
      now,
    );
    this.#sql.exec("UPDATE card_checks SET job_id = ? WHERE id = ?", (job ?? expectRow()).id, checkId);
  }

  /**
   * 下書きを前から順にカードにして、`limit` 枚入れたら止める。帳面にもう同じ英文があるものは飛ばす。
   * `level` は、作ったときの難しさ。録音の間違いから作ったカードは null。
   */
  #addCards(
    drafts: readonly CardDraft[],
    { jobId, level }: { readonly jobId: JobId | null; readonly level: Level | null },
    now: number,
    limit = drafts.length,
  ): GenerateCardsResult {
    let added = 0;
    let skipped = 0;
    for (const { scene, ja, en, alt, grammar, phrase, origin } of drafts) {
      if (added >= limit) break;
      const key = englishKey(en);
      if (this.#sql.exec("SELECT 1 FROM cards WHERE en_key = ?", key).toArray().length > 0) {
        skipped++;
        continue;
      }
      this.#sql.exec(
        `INSERT INTO cards (scene, ja, en, en_key, job_id, created_at, level, grammar, rule, alt, phrase_en, phrase_ja,
           recording_id, mistake_said, mistake_why)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        scene,
        ja,
        en,
        key,
        jobId,
        now,
        level,
        grammar?.id ?? null,
        grammar?.rule ?? null,
        alt,
        phrase?.en ?? null,
        phrase?.ja ?? null,
        origin?.recordingId ?? null,
        origin?.said ?? null,
        origin?.why ?? null,
      );
      added++;
    }
    return { added, skipped };
  }

  /** 並んだ仕事があればすぐ、動かしている仕事だけなら止まったと見る時刻に起きる。どちらもなければ起きない。 */
  async #wake(): Promise<void> {
    const at = nextWake(this.#openJobs(), Date.now());
    if (at === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(at);
  }

  #openJobs(): Job[] {
    return this.#jobs("SELECT * FROM jobs WHERE status IN ('queued', 'running') ORDER BY id");
  }

  #jobs(query: string, ...bindings: (string | number)[]): Job[] {
    return this.#sql.exec<JobRow>(query, ...bindings).toArray().map(toJob);
  }

  #save(job: Job): void {
    this.#sql.exec(
      "UPDATE jobs SET status = ?, attempts = ?, started_at = ?, finished_at = ?, result = ?, error = ? WHERE id = ?",
      job.status,
      job.attempts,
      job.startedAt,
      job.finishedAt,
      job.result === null ? null : JSON.stringify(job.result),
      job.error === null ? null : JSON.stringify(job.error),
      job.id,
    );
  }
}

/** 書くときに Day と数え方を確かめた行なので、そのまま型に直す。 */
function toEntry({ id, day, item_id, unit, amount }: LogRow): LogEntry {
  return { id, day: day as Day, itemId: item_id, unit: unit as LogEntry["unit"], amount };
}

/** 書くときに review() の結果から作った行なので、そのまま型に直す。 */
function toCardWithState(row: CardRow): CardWithState {
  const card: Card = {
    id: row.id as CardId,
    scene: row.scene,
    ja: row.ja,
    en: row.en,
    createdAt: row.created_at,
    alt: row.alt,
    // GRAMMAR から外した型の id が残っていれば、文法の欄を出さない。
    grammar: isGrammarId(row.grammar) ? { id: row.grammar, rule: row.rule } : null,
    phrase: row.phrase_en !== null && row.phrase_ja !== null ? { en: row.phrase_en, ja: row.phrase_ja } : null,
    origin:
      row.recording_id !== null && row.mistake_said !== null && row.mistake_why !== null
        ? { recordingId: row.recording_id as RecordingId, said: row.mistake_said, why: row.mistake_why }
        : null,
  };
  if (row.box === null) return { card, state: null };
  return {
    card,
    state: {
      box: row.box as Box,
      due: row.due as Day,
      reviewedOn: row.reviewed_on as Day,
      reviewedAt: row.reviewed_at ?? 0,
      introducedOn: row.introduced_on as Day,
    },
  };
}

/** 書くときに型の付いた値から作った行なので、そのまま型に直す。 */
function toRecording(row: RecordingRow): Recording {
  return {
    id: row.id as RecordingId,
    day: row.day as Day,
    createdAt: row.created_at,
    topicId: row.topic_id,
    topicTitle: row.topic_title,
    mode: row.mode as RecordingMode,
    durationMs: row.duration_ms,
    sourceUrl: row.source_url as SourceUrl | null,
    pictureId: row.picture_id as PictureId | null,
    speech: row.transcript === null || row.numbers === null ? null : { transcript: row.transcript, numbers: JSON.parse(row.numbers) },
    feedback: row.feedback === null ? null : toFeedback(row.feedback),
  };
}

/** 書くときに型の付いた値から作った行なので、そのまま型に直す。 */
function toCardCheck(row: CardCheckRow): CardCheck {
  return {
    id: row.id as CardCheckId,
    day: row.day as Day,
    createdAt: row.created_at,
    durationMs: row.duration_ms,
    cards: JSON.parse(row.cards),
    transcribed: row.words !== null,
    verdicts: row.verdicts === null ? null : JSON.parse(row.verdicts),
  };
}

/** 帳面にある添削。間違いの種類・文法・カードにする文は、あとから足したので、足す前の添削の間違いにはない。 */
type StoredFeedback = Omit<Feedback, "mistakes"> & {
  readonly mistakes: readonly (Omit<Mistake, "category" | "grammar" | "sentence"> & Partial<Mistake>)[];
};

/** 足す前の添削の間違いは、種類・文法・カードにする文を null で読む。 */
function toFeedback(json: string): Feedback {
  const feedback: StoredFeedback = JSON.parse(json);
  return {
    ...feedback,
    mistakes: feedback.mistakes.map(({ category = null, grammar = null, sentence = null, ...mistake }) => ({
      ...mistake,
      category,
      grammar,
      sentence,
    })),
  };
}

/** reviewCard が確かめた答えから書いた行なので、そのまま型に直す。 */
function toAnswer({ card_id, day, result }: AnswerRow): CardAnswer {
  return { cardId: card_id as CardId, day: day as Day, result: result as ReviewResult };
}

/** #save が型の付いた Job から書いた行なので、そのまま型に直す。 */
function toJob(row: JobRow): Job {
  return {
    id: row.id as JobId,
    kind: row.kind,
    provider: row.provider,
    input: JSON.parse(row.input),
    attempts: row.attempts,
    createdAt: row.created_at,
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    result: row.result === null ? null : JSON.parse(row.result),
    error: row.error === null ? null : JSON.parse(row.error),
  } as Job;
}

function jobErrorOf(error: unknown): JobError {
  if (error instanceof JobFailure) return { reason: error.reason, detail: error.message };
  if (error instanceof ConfigError) return { reason: "misconfigured", detail: error.message };
  console.error(`A job failed unexpectedly: ${error}`);
  return { reason: "providerError", detail: "Unexpected error while running the job" };
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function expectRow(): never {
  throw new Error("INSERT ... RETURNING gave no row");
}
