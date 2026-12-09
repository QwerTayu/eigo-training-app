import { useEffect, useRef, useState } from "preact/hooks";
import type { Day } from "../domain/day.ts";
import { MAX_MEMO, type SourceUrl } from "../domain/sources.ts";
import type { TodayView } from "../domain/today.ts";
import { FAILURE_TEXT, type Failure, fetchSources, logPractice, undoEntry } from "./api.ts";
import { handOffSource } from "./handoff.ts";
import { ACTIVITY, minuteChoices, type Progress, readSourceInput, seenNote, sheetNote, unitOf } from "./practice-sheet.ts";

/** 同じ教材を前に記録したかを、書き終えてから見に行くまでの間。 */
const SEEN_DELAY_MS = 300;

interface Props {
  readonly progress: Progress;
  readonly today: Day;
  readonly busy: boolean;
  /** 記録を変えて、今日の画面を新しくする。うまくいかなければ、わけを返す。 */
  readonly apply: (send: () => Promise<TodayView>) => Promise<Failure | null>;
  /** 記録できた。シートを閉じて、知らせを出す。 */
  readonly onLogged: (text: string) => void;
  /** シートが閉じた。閉じるボタン、中身の外、Escape のどれで閉じても、dialog の close から呼ぶ。 */
  readonly onClose: () => void;
}

/**
 * 練習のシート。行を押すと下から出し、することを読んで、終わったら分数を選んで記録する。
 * アプリの中でする練習は、その画面へ進むボタンを先に置く。今日の記録は、何回でも 1 つずつ戻せる。
 */
export function PracticeSheet({ progress, today, busy, apply, onLogged, onClose }: Props) {
  const { item, lastEntry } = progress;
  const daily = item.cadence === "daily";
  const unit = unitOf(item);
  const activity = item.cadence === "daily" ? item.activity : undefined;
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const urlField = useRef<HTMLInputElement>(null);
  const [minutes, setMinutes] = useState(item.target.min);
  const [url, setUrl] = useState("");
  const [memo, setMemo] = useState("");
  /** 記録しようとしてからは、URL の直すところを出す。 */
  const [checked, setChecked] = useState(false);
  const [seen, setSeen] = useState<{ readonly url: SourceUrl; readonly day: Day | null } | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const input = readSourceInput(url, memo);
  const typedUrl = input.kind === "ready" ? input.source.url : null;
  const seenDay = seen !== null && seen.url === typedUrl ? seen.day : null;
  const urlProblem = checked && input.kind === "invalid";
  const amount = daily ? minutes : 1;

  useEffect(() => {
    dialog.current?.showModal();
    closeButton.current?.focus();
  }, []);

  const close = () => dialog.current?.close();

  useEffect(() => {
    if (typedUrl === null) return;
    let current = true;
    const timer = setTimeout(
      () =>
        fetchSources(typedUrl).then(
          ({ entries }) => current && setSeen({ url: typedUrl, day: entries[0]?.day ?? null }),
          () => undefined,
        ),
      SEEN_DELAY_MS,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [typedUrl]);

  /** URL の形が違えば、その欄へ移って止める。 */
  const sourceOrStop = () => {
    setChecked(true);
    if (input.kind !== "invalid") return input.kind === "ready" ? input.source : null;
    urlField.current?.focus();
    return undefined;
  };

  const log = async () => {
    if (busy) return;
    const source = sourceOrStop();
    if (source === undefined) return;
    const failure = await apply(() => logPractice(item.id, amount, source));
    if (failure) setStatus(FAILURE_TEXT[failure]);
    else onLogged(`${item.label} ${amount} ${unit}を記録した`);
  };

  /** 録音の画面へ、書いた教材を渡す。URL の形が違えば進まない。 */
  const start = (event: MouseEvent) => {
    if (activity !== "recording") return;
    const source = sourceOrStop();
    if (source === undefined) event.preventDefault();
    else handOffSource(source);
  };

  const undo = async () => {
    if (busy || lastEntry === null) return;
    const failure = await apply(() => undoEntry(lastEntry.id));
    setStatus(failure ? FAILURE_TEXT[failure] : `1 つ戻した（${lastEntry.amount} ${unit}）`);
    // 戻す記録がなくなると、このボタンは消える。フォーカスを閉じるボタンに移す。
    requestAnimationFrame(() => document.activeElement === document.body && closeButton.current?.focus());
  };

  const paste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text === "") throw new Error("The clipboard has no text");
      setUrl(text);
      setStatus(null);
    } catch {
      urlField.current?.focus();
      setStatus("貼り付けられなかった。URL の欄を長押しして貼り付ける");
    }
  };

  const canPaste = typeof navigator.clipboard?.readText === "function";
  const logLabel = activity
    ? `${ACTIVITY[activity].without} ${amount} ${unit}を記録`
    : daily
      ? `終わった、${amount} 分を記録`
      : "1 回を記録";

  return (
    <dialog
      ref={dialog}
      class="sheet"
      aria-modal="true"
      aria-labelledby="sheet-title"
      onClose={onClose}
      onClick={(event) => event.target === event.currentTarget && close()}
    >
      <div class="sheet-body">
        <span class="grabber" aria-hidden="true" />
        <header class="sheet-head">
          <div>
            <h2 id="sheet-title">{item.label}</h2>
            <p>{sheetNote(progress)}</p>
          </div>
          <button type="button" ref={closeButton} class="text-button" onClick={close}>
            閉じる
          </button>
        </header>

        {item.steps.length > 0 && (
          <section class="steps" aria-labelledby="steps-title">
            <h3 id="steps-title">すること</h3>
            <ol>
              {item.steps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          </section>
        )}

        {item.takesSource && (
          <div class="source">
            <label class="field-label" for="sheet-url">
              教材の URL（なくてよい）
            </label>
            <div class="source-line">
              <input
                id="sheet-url"
                ref={urlField}
                class="text"
                type="url"
                inputMode="url"
                autocomplete="off"
                autoCapitalize="off"
                spellcheck={false}
                enterKeyHint="done"
                placeholder="https://"
                value={url}
                aria-invalid={urlProblem ? "true" : undefined}
                aria-describedby={urlProblem ? "sheet-url-problem" : seenDay ? "sheet-url-seen" : undefined}
                onInput={(event) => setUrl(event.currentTarget.value)}
              />
              {canPaste && (
                <button type="button" class="plain stock paste" onClick={() => void paste()}>
                  貼り付け
                </button>
              )}
            </div>
            {urlProblem && (
              <p class="problem" id="sheet-url-problem">
                http:// か https:// で始まる URL を書く
              </p>
            )}
            {seenDay && (
              <p class="seen" id="sheet-url-seen">
                {seenNote(seenDay, today)}
              </p>
            )}
            {url.trim() !== "" && (
              <>
                <label class="field-label" for="sheet-memo">
                  メモ（記事の題など。なくてよい）
                </label>
                <input
                  id="sheet-memo"
                  class="text"
                  type="text"
                  autocomplete="off"
                  enterKeyHint="done"
                  maxLength={MAX_MEMO}
                  value={memo}
                  onInput={(event) => setMemo(event.currentTarget.value)}
                />
              </>
            )}
          </div>
        )}

        {activity && (
          <a class="next stock" href={ACTIVITY[activity].hash} onClick={start}>
            {ACTIVITY[activity].start}
          </a>
        )}

        {item.cadence === "daily" && (
          <fieldset class="amounts">
            <legend class="field-label">やった分数</legend>
            <div class="chips">
              {minuteChoices(item.target).map((choice) => (
                <label class="chip" key={choice}>
                  <input
                    type="radio"
                    class="visually-hidden"
                    name="sheet-minutes"
                    checked={minutes === choice}
                    onChange={() => setMinutes(choice)}
                  />
                  {choice}
                  <span class="visually-hidden"> 分</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}

        <button type="button" class={activity ? "plain stock log" : "next stock"} aria-disabled={busy} onClick={() => void log()}>
          {logLabel}
        </button>

        {lastEntry && (
          <button type="button" class="text-button undo" aria-disabled={busy} onClick={() => void undo()}>
            今日の記録を 1 つ戻す（{lastEntry.amount} {unit}）
          </button>
        )}
        <p class="sheet-status" role="status">
          {status}
        </p>
      </div>
    </dialog>
  );
}
