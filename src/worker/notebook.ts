import { DurableObject } from "cloudflare:workers";
import {
  type Box,
  type CardDraft,
  type CardId,
  type CardSession,
  type CardWithState,
  CARDS_PER_BATCH,
  type GenerateCardsResult,
  englishKey,
  type ReviewResult,
  review,
  todayQueue,
} from "../domain/cards.ts";
import { type Day, weekStart } from "../domain/day.ts";
import { advance, isKind, isStale, type Job, type JobError, type JobEvent, type JobId, type JobOf, nextWake } from "../domain/jobs.ts";
import { itemFor, type Menu, parseMenu } from "../domain/menu.ts";
import sample from "../domain/sample-menu.json" with { type: "json" };
import { DEFAULT_SETTINGS, type ProviderName, parseSettings, type Settings } from "../domain/settings.ts";
import { type LogEntry, type TodayView, todayView } from "../domain/today.ts";
import type { Env } from "./app.ts";
import { cardRequest, parseCardDrafts } from "./card-writer.ts";
import { ConfigError } from "./config.ts";
import { JobFailure } from "./job-failure.ts";
import { connect, type Llm } from "./llm.ts";

/** 記録を変えたときの答え。断ったときは、わけだけを返す。 */
export type Outcome = { readonly view: TodayView } | { readonly refused: "unknownItem" | "notUndoable" };

/** 文を作る仕事を頼んだときの答え。LLM の設定が足りなければ、並べずに断る。 */
export type JobOutcome = { readonly job: Job } | { readonly refused: "misconfigured"; readonly problem: string };

type LogRow = { id: number; day: string; item_id: string; unit: string; amount: number };

type CardRow = {
  id: number;
  scene: string;
  ja: string;
  en: string;
  created_at: number;
  box: number | null;
  due: string | null;
  reviewed_on: string | null;
  reviewed_at: number | null;
  introduced_on: string | null;
};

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

const CARD_COLUMNS = `c.id, c.scene, c.ja, c.en, c.created_at, r.box, r.due, r.reviewed_on, r.reviewed_at, r.introduced_on
  FROM cards c LEFT JOIN card_reviews r ON r.card_id = c.id`;

/** LLM に見せる、もう帳面にある英文の数。同じ文を作らないように頼む。 */
const AVOID_RECENT = 60;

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
    // 一度でも答えたカードの、復習の状態。
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS card_reviews (
      card_id INTEGER PRIMARY KEY REFERENCES cards (id),
      box INTEGER NOT NULL CHECK (box BETWEEN 1 AND 5),
      due TEXT NOT NULL,
      reviewed_on TEXT NOT NULL,
      reviewed_at INTEGER NOT NULL,
      introduced_on TEXT NOT NULL
    )`);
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
    this.#sql.exec("CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL)");
    this.#sql.exec("INSERT OR IGNORE INTO settings (id, value) VALUES (1, ?)", JSON.stringify(DEFAULT_SETTINGS));
    // 録音のお題は、あとから設定に足した。お題のない前の形の設定には、見本のお題を入れる。
    this.#sql.exec(
      "UPDATE settings SET value = json_set(value, '$.topics', json(?)) WHERE id = 1 AND json_type(value, '$.topics') IS NULL",
      JSON.stringify(DEFAULT_SETTINGS.topics),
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
    return todayView({ menu: this.menu(), today, entries, practiced });
  }

  /** 記録を 1 件足す。数え方は、今のメニューにあるその練習のもの。 */
  log(today: Day, itemId: string, amount: number, now: number): Outcome {
    const item = this.menu().find(({ id }) => id === itemId);
    if (!item) return { refused: "unknownItem" };
    this.#sql.exec(
      "INSERT INTO logs (day, item_id, unit, amount, created_at) VALUES (?, ?, ?, ?, ?)",
      today,
      itemId,
      item.target.kind,
      amount,
      now,
    );
    return { view: this.today(today) };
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
    };
  }

  /** カードに答える。ないカードには null を返す。今日出す番でないカードへの答えは、何も変えない。 */
  reviewCard(today: Day, cardId: CardId, result: ReviewResult, now: number): CardSession | null {
    const [row] = this.#sql.exec<CardRow>(`SELECT ${CARD_COLUMNS} WHERE c.id = ?`, cardId).toArray();
    if (!row) return null;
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
    }
    return this.cardSession(today);
  }

  /**
   * 文を作る仕事を並べて、すぐ返す。まだ終わっていない文を作る仕事があれば、新しく並べずにそれを返す。
   * 今の設定の LLM につなぐ設定が足りなければ、並べずに断る。
   */
  async generateCards(now: number): Promise<JobOutcome> {
    this.#reconcile(now);
    let [job] = this.#jobs("SELECT * FROM jobs WHERE kind = 'generateCards' AND status IN ('queued', 'running') ORDER BY id LIMIT 1");
    if (!job) {
      const { provider, scenes } = this.settings();
      try {
        this.llmFor(provider);
      } catch (error) {
        if (error instanceof ConfigError) return { refused: "misconfigured", problem: error.message };
        throw error;
      }
      [job] = this.#jobs(
        "INSERT INTO jobs (kind, status, provider, input, attempts, created_at) VALUES ('generateCards', 'queued', ?, ?, 0, ?) RETURNING *",
        provider,
        JSON.stringify({ scenes, count: CARDS_PER_BATCH }),
        now,
      );
    }
    await this.#wake();
    return { job: job ?? expectRow() };
  }

  job(id: JobId): Job | null {
    return this.#jobs("SELECT * FROM jobs WHERE id = ?", id)[0] ?? null;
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

  /** 止まった仕事を片付け、並んだ仕事を 1 つ動かす。次に起きる時刻は、終わったあとの仕事の状態から決め直す。 */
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
        const result = this.#addCards(drafts, job.id, Date.now());
        if (result.added > 0) return { type: "succeed", at: Date.now(), result };
        const detail = `All ${result.skipped} sentences were already in the notebook`;
        return { type: "fail", at: Date.now(), error: { reason: "duplicates", detail } };
      });
    } catch (error) {
      this.#settle(job, () => ({ type: "fail", at: Date.now(), error: jobErrorOf(error) }));
    }
  }

  /**
   * 動かした回の仕事を終える。止まったと見て並べ直されたり失敗にされたりしていれば、何もしない。
   * 終わりの状態と、そのときに書くもの（カード）は、1 つのトランザクションで書く。
   */
  #settle(job: JobOf<"generateCards">, decide: () => JobEvent<"generateCards">): void {
    this.ctx.storage.transactionSync(() => {
      const current = this.job(job.id);
      if (current?.status !== "running" || current.attempts !== job.attempts) return;
      this.#save(advance(current, decide()));
    });
  }

  #addCards(drafts: readonly CardDraft[], jobId: JobId, now: number): GenerateCardsResult {
    let added = 0;
    for (const { scene, ja, en } of drafts) {
      const key = englishKey(en);
      if (this.#sql.exec("SELECT 1 FROM cards WHERE en_key = ?", key).toArray().length > 0) continue;
      this.#sql.exec("INSERT INTO cards (scene, ja, en, en_key, job_id, created_at) VALUES (?, ?, ?, ?, ?, ?)", scene, ja, en, key, jobId, now);
      added++;
    }
    return { added, skipped: drafts.length - added };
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
  const card = { id: row.id as CardId, scene: row.scene, ja: row.ja, en: row.en, createdAt: row.created_at };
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

function expectRow(): never {
  throw new Error("INSERT ... RETURNING gave no row");
}
