import { useEffect, useRef, useState } from "preact/hooks";
import type { TodayView } from "../domain/today.ts";
import { FAILURE_TEXT, type Failure, failureOf, fetchToday } from "./api.ts";
import { dailyNote, formatDay, nextReason, range } from "./format.ts";
import { CheckIcon, PlusIcon } from "./icons.tsx";
import { PracticeSheet } from "./PracticeSheet.tsx";
import { ACTIVITY } from "./practice-sheet.ts";

type Load =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly view: TodayView }
  | { readonly kind: "failed"; readonly failure: Failure };

const NOTICE_MS = 6000;

/** 練習のシートを開く。押したボタンを渡すと、閉じたときにそこへフォーカスを戻す。 */
type Open = (itemId: string, from: HTMLElement) => void;

export function Today() {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** シートを開いている練習。 */
  const [open, setOpen] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);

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

  async function apply(send: () => Promise<TodayView>): Promise<Failure | null> {
    setBusy(true);
    try {
      setLoad({ kind: "ready", view: await send() });
      return null;
    } catch (error) {
      return failureOf(error);
    } finally {
      setBusy(false);
    }
  }

  const openSheet: Open = (itemId, from) => {
    opener.current = from;
    setOpen(itemId);
  };

  /** 閉じたら、開いたボタンへフォーカスを戻す。記録して下のボタンが変わっていれば、その練習の行へ戻す。 */
  const closeSheet = () => {
    const itemId = open;
    setOpen(null);
    requestAnimationFrame(() => {
      const back = opener.current?.isConnected ? opener.current : document.querySelector<HTMLElement>(`[data-item="${itemId}"]`);
      back?.focus();
    });
  };

  const view = load.kind === "ready" ? load.view : null;
  const progress = view && open !== null ? [...view.daily, ...view.weekly].find(({ item }) => item.id === open) : undefined;

  return (
    <>
      <main class="screen" aria-busy={load.kind === "loading"}>
        {view && <Page view={view} onOpen={openSheet} />}
        {load.kind === "failed" && (
          <div class="message">
            <p>{FAILURE_TEXT[load.failure]}</p>
            <button type="button" class="plain stock" onClick={() => location.reload()}>
              読み込み直す
            </button>
          </div>
        )}
      </main>
      {view && progress && (
        <PracticeSheet
          key={progress.item.id}
          progress={progress}
          today={view.today}
          busy={busy}
          apply={apply}
          onLogged={(text) => {
            closeSheet();
            setNotice(text);
          }}
          onClose={closeSheet}
        />
      )}
      <div role="status">
        {notice && (
          <div class="toast" key={notice}>
            <span>{notice}</span>
          </div>
        )}
      </div>
    </>
  );
}

function Page({ view, onOpen }: { view: TodayView; onOpen: Open }) {
  const { next } = view;
  const activity = next?.item.cadence === "daily" ? next.item.activity : undefined;
  const reason = next?.reason && <small>{nextReason(next.reason)}</small>;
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
              data-item={progress.item.id}
              aria-haspopup="dialog"
              onClick={(event) => onOpen(progress.item.id, event.currentTarget)}
            >
              <span class="check">{progress.met && <CheckIcon />}</span>
              <span class="item-text">
                <span class="item-label">{progress.item.label}</span>
                <span class="item-note">{dailyNote(progress)}</span>
              </span>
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
                data-item={item.id}
                aria-haspopup="dialog"
                onClick={(event) => onOpen(item.id, event.currentTarget)}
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
              </button>
            ))}
          </div>
        </section>
      )}

      {activity ? (
        <a class="next stock" href={ACTIVITY[activity].hash}>
          {ACTIVITY[activity].next}
          {reason}
        </a>
      ) : next ? (
        <button type="button" class="next stock" aria-haspopup="dialog" onClick={(event) => onOpen(next.item.id, event.currentTarget)}>
          次は{next.item.label}
          {reason}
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
