import { useEffect, useRef, useState } from "preact/hooks";
import type { Day } from "../domain/day.ts";
import type { Candidate, MaterialsView } from "../domain/materials.ts";
import { DIFFICULTIES, type Difficulty, dayWith, type ItemSource, MAX_MEMO } from "../domain/sources.ts";
import type { TodayView } from "../domain/today.ts";
import { FAILURE_TEXT, type Failure, failureOf, fetchItemSources, fetchMaterials, findMaterials, logPractice, undoEntry } from "./api.ts";
import { handOffSource } from "./handoff.ts";
import {
  ACTIVITY,
  askLabel,
  candidateNote,
  DIFFICULTY_TEXT,
  findsNote,
  isSearching,
  memoFor,
  minuteChoices,
  nextAskNote,
  type Progress,
  picksOf,
  readSourceInput,
  sheetNote,
  unitOf,
} from "./practice-sheet.ts";

/** 教材の候補を探している間に、様子を見に行く間。 */
const POLL_MS = 3000;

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
  const dayLine = useRef<HTMLParagraphElement>(null);
  const [minutes, setMinutes] = useState(item.target.min);
  const [url, setUrl] = useState("");
  const [memo, setMemo] = useState("");
  /** 書いた教材の難しさの感想。押さなければ null で、教材と一緒に記録に付ける。 */
  const [difficulty, setDifficulty] = useState<Difficulty | null>(null);
  /** 記録しようとしてからは、URL の直すところを出す。 */
  const [checked, setChecked] = useState(false);
  /** この練習に付けた教材。読めるまでと、読めなかったときは null。 */
  const [sources, setSources] = useState<readonly ItemSource[] | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  /** この練習の教材の候補。読めるまでと、読めなかったときは null。 */
  const [materials, setMaterials] = useState<MaterialsView | null>(null);
  /** 探すよう頼めなかったわけ。 */
  const [findProblem, setFindProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const searching = materials !== null && isSearching(materials);

  const input = readSourceInput(url, memo);
  const typedUrl = input.kind === "ready" ? input.source.url : null;
  /** 書いた教材で、今日が何日目か。 */
  const sourceDay = typedUrl !== null && sources !== null ? dayWith(sources, typedUrl, today) : null;
  const urlProblem = checked && input.kind === "invalid";
  const amount = daily ? minutes : 1;

  useEffect(() => {
    dialog.current?.showModal();
    closeButton.current?.focus();
  }, []);

  const close = () => dialog.current?.close();

  // 記録を 1 つ戻すと、教材の日の数も変わる。今日の最後の記録が変わるたびに読み直す。
  const lastEntryId = lastEntry?.id ?? null;
  useEffect(() => {
    if (!item.takesSource) return;
    let current = true;
    fetchItemSources(item.id).then(
      (view) => current && setSources(view.sources),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [item.id, item.takesSource, lastEntryId]);

  // 教材の候補を読み、決まりで探すときなら、探すよう頼む（週に 1 回か、今の教材を 5 日使ったとき。1 日に 1 回まで）。
  useEffect(() => {
    if (!item.takesSource) return;
    let current = true;
    fetchMaterials(item.id)
      .then(async (view) => {
        if (!current) return;
        setMaterials(view);
        if (view.due) {
          const started = await findMaterials(item.id, false);
          if (current) setMaterials(started);
        }
      })
      .catch((error: unknown) => current && setFindProblem(`候補を読めなかった。${FAILURE_TEXT[failureOf(error)]}`));
    return () => {
      current = false;
    };
  }, [item.id, item.takesSource]);

  // 探している間は、シートを開いている間だけ、少しずつ様子を見に行く。
  useEffect(() => {
    if (!searching) return;
    let current = true;
    const timer = setTimeout(() => fetchMaterials(item.id).then((view) => current && setMaterials(view), () => undefined), POLL_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [materials]);

  const ask = async () => {
    if (asking) return;
    setAsking(true);
    setFindProblem(null);
    try {
      setMaterials(await findMaterials(item.id, true));
    } catch (error) {
      setFindProblem(`探せなかった。${FAILURE_TEXT[failureOf(error)]}`);
    } finally {
      setAsking(false);
    }
  };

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
    const failure = await apply(() => logPractice(item.id, amount, source === null ? null : { source, difficulty }));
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

  /** URL を丸ごと入れ替える。メモは、その教材に前に書いたメモにする。感想は、押し直してもらう。 */
  const fill = (text: string) => {
    setUrl(text);
    setMemo(memoFor(sources, text));
    setDifficulty(null);
    setStatus(null);
  };

  /** 前に使った教材を入れる。押した行は消えるので、何日目かの一言へフォーカスを移す。 */
  const pick = (source: ItemSource) => {
    fill(source.url);
    requestAnimationFrame(() => dayLine.current?.focus());
  };

  /** 教材の候補を入れる。メモは候補の題にする。押した欄は消えるので、何日目かの一言へフォーカスを移す。 */
  const pickCandidate = ({ url: link, title }: Candidate) => {
    setUrl(link);
    setMemo(title.slice(0, MAX_MEMO));
    setDifficulty(null);
    setStatus(null);
    requestAnimationFrame(() => dayLine.current?.focus());
  };

  const paste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text === "") throw new Error("The clipboard has no text");
      fill(text);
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
                aria-describedby={urlProblem ? "sheet-url-problem" : sourceDay !== null ? "sheet-url-day" : undefined}
                onInput={(event) => {
                  // メモと感想はその URL の教材のもの。URL を消したら、どちらも消す。
                  setUrl(event.currentTarget.value);
                  if (event.currentTarget.value.trim() !== "") return;
                  setMemo("");
                  setDifficulty(null);
                }}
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
            {sourceDay !== null && (
              <p class="source-day" id="sheet-url-day" ref={dayLine} tabIndex={-1}>
                この教材は今日で {sourceDay} 日目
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
                <p class="field-label" id="sheet-feel-title">
                  この教材の難しさ（なくてよい）
                </p>
                <div class="chips feel" role="group" aria-labelledby="sheet-feel-title">
                  {DIFFICULTIES.map((value) => (
                    <button
                      type="button"
                      key={value}
                      class="chip"
                      aria-pressed={difficulty === value}
                      onClick={() => setDifficulty(difficulty === value ? null : value)}
                    >
                      {DIFFICULTY_TEXT[value]}
                    </button>
                  ))}
                </div>
              </>
            )}
            {url.trim() === "" && sources !== null && sources.length > 0 && (
              <section class="picks" aria-labelledby="sheet-picks-title">
                <h3 id="sheet-picks-title" class="field-label">
                  前に使った教材
                </h3>
                <ul>
                  {picksOf(sources, today).map(({ source, title, note }) => (
                    <li key={source.url}>
                      <button type="button" onClick={() => pick(source)}>
                        <span class="recent-title source-title">{title}</span>
                        <span class="recent-note">{note}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {url.trim() === "" && (materials !== null || findProblem !== null) && (
              <section class="picks finds" aria-labelledby="sheet-finds-title" aria-busy={searching}>
                <h3 id="sheet-finds-title" class="field-label">
                  教材の候補
                </h3>
                {materials?.found && materials.found.candidates.length > 0 && (
                  <ul>
                    {materials.found.candidates.map((candidate) => (
                      <li key={candidate.url} class="find">
                        <button type="button" onClick={() => pickCandidate(candidate)}>
                          <span class="recent-title find-title">{candidate.title}</span>
                          <span class="recent-note">{candidateNote(candidate)}</span>
                          {candidate.reason !== "" && <span class="find-reason">{candidate.reason}</span>}
                        </button>
                        <a
                          class="text-button find-open"
                          href={candidate.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`${candidate.title}を開く`}
                        >
                          開く
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
                <p class="finds-note" role="status">
                  {findProblem ?? (materials && findsNote(materials, today))}
                </p>
                {materials && askLabel(materials) !== null && (
                  <button type="button" class="text-button finds-ask" aria-disabled={asking} onClick={() => void ask()}>
                    {askLabel(materials)}
                  </button>
                )}
                {materials && nextAskNote(materials, today) !== null && <p class="finds-note">{nextAskNote(materials, today)}</p>}
              </section>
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
