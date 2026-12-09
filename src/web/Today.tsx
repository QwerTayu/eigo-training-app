import { useEffect, useState } from "preact/hooks";
import type { PracticeItem } from "../domain/menu.ts";
import type { TodayView } from "../domain/today.ts";
import { FAILURE_TEXT, type Failure, failureOf, fetchToday, logPractice, undoEntry } from "./api.ts";
import { dailyNote, formatDay, range } from "./format.ts";
import { CheckIcon, PlusIcon } from "./icons.tsx";

type Load =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly view: TodayView }
  | { readonly kind: "failed"; readonly failure: Failure };

/** 下に少しのあいだ出す知らせ。`undo` があれば、その記録を取り消せる。 */
interface Notice {
  readonly text: string;
  readonly undo: number | null;
}

const NOTICE_MS = 6000;

/** 1 回押したときに足す量。毎日の練習は下の分数、毎週の練習は 1 回。 */
const stepOf = (item: PracticeItem) => (item.cadence === "daily" ? item.target.min : 1);
const unitOf = (item: PracticeItem) => (item.cadence === "daily" ? "分" : "回");

export function Today() {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    const refresh = () =>
      fetchToday().then(
        (view) => setLoad({ kind: "ready", view }),
        (error: unknown) => setLoad({ kind: "failed", failure: failureOf(error) }),
      );
    // ホーム画面から開き直したときに、日が変わっていれば今日に直す。
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  async function change(send: () => Promise<TodayView>, noticeFor: (view: TodayView) => Notice) {
    if (busy) return;
    setBusy(true);
    try {
      const view = await send();
      setLoad({ kind: "ready", view });
      setNotice(noticeFor(view));
    } catch (error) {
      setNotice({ text: FAILURE_TEXT[failureOf(error)], undo: null });
    } finally {
      setBusy(false);
    }
  }

  const log = (item: PracticeItem) => {
    const amount = stepOf(item);
    void change(
      () => logPractice(item.id, amount),
      (view) => ({
        text: `${item.label} ${amount} ${unitOf(item)}を記録した`,
        undo: [...view.daily, ...view.weekly].find((progress) => progress.item.id === item.id)?.lastEntry?.id ?? null,
      }),
    );
  };

  const undo = (entryId: number) => void change(() => undoEntry(entryId), () => ({ text: "取り消した", undo: null }));

  return (
    <>
      <main class="screen" aria-busy={load.kind === "loading"}>
        {load.kind === "ready" && <Sheet view={load.view} busy={busy} onLog={log} />}
        {load.kind === "failed" && (
          <div class="message">
            <p>{FAILURE_TEXT[load.failure]}</p>
            <button type="button" class="plain stock" onClick={() => location.reload()}>
              読み込み直す
            </button>
          </div>
        )}
      </main>
      <div role="status">
        {notice && (
          <div class="toast" key={notice.text + String(notice.undo)}>
            <span>{notice.text}</span>
            {notice.undo !== null && (
              <button type="button" onClick={() => notice.undo !== null && undo(notice.undo)}>
                取り消す
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function Sheet({ view, busy, onLog }: { view: TodayView; busy: boolean; onLog: (item: PracticeItem) => void }) {
  const next = view.daily.find(({ item, met }) => !item.optional && !met)?.item;
  return (
    <>
      <header class="masthead">
        <div>
          <p>{formatDay(view.today)}</p>
          <h1>今日の練習</h1>
        </div>
        <Streak days={view.streak} />
        <a class="text-button settings-button" href="#today/settings">
          設定
        </a>
      </header>

      <section class="minutes" aria-label="今日の分数">
        <b>
          {view.minutes}
          <small>分</small>
        </b>
        <div>
          <div
            class="meter"
            role="progressbar"
            aria-label="毎日の目標までの分数"
            aria-valuemin={0}
            aria-valuemax={view.goal}
            aria-valuenow={Math.min(view.minutes, view.goal)}
          >
            <span style={`--done: ${view.goal === 0 ? 1 : Math.min(view.minutes / view.goal, 1)}`} />
          </div>
          <span>毎日の目標 {view.goal} 分</span>
        </div>
      </section>

      <ul class="items" aria-label="毎日の練習">
        {view.daily.map((progress) => (
          <li key={progress.item.id}>
            <button
              type="button"
              class="item stock"
              data-met={String(progress.met)}
              aria-disabled={busy}
              onClick={() => onLog(progress.item)}
            >
              <span class="check">{progress.met && <CheckIcon />}</span>
              <span class="item-text">
                <span class="item-label">{progress.item.label}</span>
                <span class="item-note">{dailyNote(progress)}</span>
              </span>
              <span class="visually-hidden">。押すと {stepOf(progress.item)} 分を記録する</span>
            </button>
          </li>
        ))}
      </ul>

      {view.weekly.length > 0 && (
        <section class="week">
          <h2>今週</h2>
          <div class="week-cells graph">
            {view.weekly.map(({ item, count, met }) => (
              <button
                type="button"
                key={item.id}
                class="week-cell"
                data-met={String(met)}
                aria-disabled={busy}
                onClick={() => onLog(item)}
              >
                <span>
                  <small>{item.label}</small>
                  <span>
                    <b>{count}</b> / {range(item.target)} 回
                  </span>
                </span>
                <span class="plus stock" aria-hidden="true">
                  <PlusIcon />
                </span>
                <span class="visually-hidden">。押すと 1 回を記録する</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {next?.activity === "cards" ? (
        <a class="next stock" href="#cards">
          カードの続きから
        </a>
      ) : next ? (
        <button type="button" class="next stock" aria-disabled={busy} onClick={() => onLog(next)}>
          {next.label} {next.target.min} 分を記録
        </button>
      ) : (
        <p class="done-note">
          <CheckIcon />
          今日の目標に届いた
        </p>
      )}
    </>
  );
}

function Streak({ days }: { days: number }) {
  return (
    <div class="streak">
      <div>
        {days > 0 ? (
          <>
            <b>{days}</b>
            <span>日つづいた</span>
          </>
        ) : (
          <span>今日から</span>
        )}
      </div>
    </div>
  );
}
