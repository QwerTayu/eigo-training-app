import { DurableObject } from "cloudflare:workers";
import { type Day, weekStart } from "../domain/day.ts";
import { type Menu, parseMenu } from "../domain/menu.ts";
import sample from "../domain/sample-menu.json" with { type: "json" };
import { type LogEntry, type TodayView, todayView } from "../domain/today.ts";
import type { Env } from "./app.ts";

/** 記録を変えたときの答え。断ったときは、わけだけを返す。 */
export type Outcome = { readonly view: TodayView } | { readonly refused: "unknownItem" | "notUndoable" };

type LogRow = { id: number; day: string; item_id: string; unit: string; amount: number };

/**
 * メニューと記録を持つ、ただ 1 つの帳面。名前は `me` だけを使う。
 * SQLite の操作は同期で、Durable Object は 1 度に 1 つのリクエストしか動かさないので、読んでから書くまでの間に割り込まれない。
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
}

/** 書くときに Day と数え方を確かめた行なので、そのまま型に直す。 */
function toEntry({ id, day, item_id, unit, amount }: LogRow): LogEntry {
  return { id, day: day as Day, itemId: item_id, unit: unit as LogEntry["unit"], amount };
}
