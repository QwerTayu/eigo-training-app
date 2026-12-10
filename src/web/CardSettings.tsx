import { useEffect, useRef, useState } from "preact/hooks";
import { MAX_CHECK_CARDS, MAX_CHECK_MS } from "../domain/card-checks.ts";
import { GRAMMAR, grammarOf, isGrammarId } from "../domain/grammar.ts";
import { EASIER_AT, HARDER_AT, LEVEL_INFO, LEVELS } from "../domain/level.ts";
import { MISTAKE_WINDOW_DAYS, WEAK_MIN_MISTAKES } from "../domain/mistakes.ts";
import type { Settings } from "../domain/settings.ts";
import { FAILURE_TEXT, failureOf, fetchSettings, saveSettings } from "./api.ts";
import { CheckIcon } from "./icons.tsx";

interface Props {
  /** まだ一度も出していないカードのうち、作り直すときに捨てるカードの数。録音から作ったカードは数えない。 */
  readonly replaceable: number;
  /** 文を作っている途中なら、作り直せない。 */
  readonly generating: boolean;
  readonly busy: boolean;
  readonly judgeShown: boolean;
  readonly onJudgeShown: (shown: boolean) => void;
  /** 通して録るか。この端末だけに覚える。 */
  readonly recordOn: boolean;
  readonly onRecordOn: (on: boolean) => void;
  /** まだ出していないカードを捨てて、今の設定で作り直す。 */
  readonly onReplace: () => void;
  readonly onClose: () => void;
  readonly onNotice: (text: string) => void;
}

const tenths = (ratio: number) => Math.round(ratio * 10);

const LEVEL_HINT =
  `文を作るとき、今の難しさで作ったカードの答えを見て 1 段ずつ変える。最初の答えの ${tenths(HARDER_AT)} 割以上を言えたら難しく、` +
  `${tenths(EASIER_AT)} 割以上がもう一度ならやさしくする。選び直すと、そこから数え直す。`;

const UNIT_HINT =
  "本で学んでいる文法を選ぶと、その文法だけで文を作る。" +
  `おまかせなら上から順に進み、最初の答えの ${tenths(HARDER_AT)} 割以上を言えた文法から次へ進む。` +
  `ただし、直近 ${MISTAKE_WINDOW_DAYS / 7} 週の録音の添削で、同じ文法の間違いが ${WEAK_MIN_MISTAKES} つ以上あれば、` +
  "いちばん多い文法を先に練習する。";

const RECORD_HINT =
  `答え方はいつもと同じ。画面を離れるか、今日のカードが終わったら送り、カードごとに、言った英語の意味が通じて文法が正しいかを LLM が確かめる。` +
  `言えたにしたのに間違えていたカードは、もう一度に戻す。1 回に録るのは ${MAX_CHECK_MS / 60_000} 分か ${MAX_CHECK_CARDS} 枚まで。`;

/** カードの画面の中に開く、難しさ・文法の単元・通して録るか・答えのめやすの設定。難しさと単元は、変えたらすぐ帳面に書く。 */
export function CardSettings({
  replaceable,
  generating,
  busy,
  judgeShown,
  onJudgeShown,
  recordOn,
  onRecordOn,
  onReplace,
  onClose,
  onNotice,
}: Props) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const replace = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    fetchSettings().then(setSettings, () => setFailed(true));
  }, []);

  // 確かめる文に替えたら「やめる」へ、やめたら「作り直す」へフォーカスを戻す。
  const confirmShown = useRef(false);
  useEffect(() => {
    if (confirming) cancel.current?.focus({ preventScroll: true });
    else if (confirmShown.current) replace.current?.focus({ preventScroll: true });
    confirmShown.current = confirming;
  }, [confirming]);

  const save = async (next: Settings, done: string) => {
    if (saving || settings === null) return;
    const before = settings;
    setSettings(next);
    setSaving(true);
    try {
      setSettings(await saveSettings(next));
      onNotice(done);
    } catch (error) {
      setSettings(before);
      onNotice(FAILURE_TEXT[failureOf(error)]);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <header class="card-bar">
        <button type="button" class="back" onClick={onClose}>
          閉じる
        </button>
      </header>
      <h1 tabIndex={-1} ref={heading}>
        カードの設定
      </h1>

      {settings === null ? (
        <p class="hint">{failed ? "設定を読めなかった。閉じて開き直す" : "読んでいる"}</p>
      ) : (
        <>
          <section class="settings-group">
            <h2 id="level-title">難しさ</h2>
            <div class="choices" role="radiogroup" aria-labelledby="level-title">
            {LEVELS.map((level) => {
              const { name, cefr, words } = LEVEL_INFO[level];
              return (
                <label class="choice stock" key={level}>
                  <input
                    type="radio"
                    name="level"
                    class="visually-hidden"
                    checked={settings.level === level}
                    onChange={() => void save({ ...settings, level }, `難しさを「${name}」にした。次に作る文から変わる`)}
                  />
                  <span class="choice-mark" aria-hidden="true">
                    <CheckIcon />
                  </span>
                  <span class="item-text">
                    <span class="item-label">{name}</span>
                    <span class="item-note">
                      {cefr}・{words[0]}〜{words[1]} 語
                    </span>
                  </span>
                </label>
              );
            })}
            </div>
            <p class="hint">{LEVEL_HINT}</p>
          </section>

          <section class="settings-group">
            <h2>
              <label for="unit">文法の単元</label>
            </h2>
            <select
              id="unit"
              class="select"
              value={settings.unit ?? ""}
              onChange={(event) => {
                const value = event.currentTarget.value;
                const unit = isGrammarId(value) ? value : null;
                void save({ ...settings, unit }, unit === null ? "文法は進み具合で選ぶ" : `「${grammarOf(unit).name}」で文を作る`);
              }}
            >
              <option value="">おまかせ（進み具合で選ぶ）</option>
              {GRAMMAR.map(({ id, name }, i) => (
                <option key={id} value={id}>
                  {i + 1}. {name}
                </option>
              ))}
            </select>
            <p class="hint">{UNIT_HINT}</p>
          </section>
        </>
      )}

      {!generating && replaceable > 0 && (
        <section class="settings-group">
          <h2>まだ出していないカード</h2>
          <p class="hint">{replaceable} 枚ある。捨てると、今の設定で作り直す。答えたカードと、録音の間違いから作ったカードは残る。</p>
          {confirming ? (
            <div class="confirm">
              <p>まだ出していない {replaceable} 枚を捨てる。元に戻せない。</p>
              <div class="confirm-buttons">
                <button type="button" class="plain stock" ref={cancel} onClick={() => setConfirming(false)}>
                  やめる
                </button>
                <button type="button" class="plain stock confirm-yes" aria-disabled={busy} onClick={onReplace}>
                  捨てて作り直す
                </button>
              </div>
            </div>
          ) : (
            <button type="button" class="plain stock replace" ref={replace} onClick={() => setConfirming(true)}>
              作り直す
            </button>
          )}
        </section>
      )}

      <section class="settings-group">
        <h2>通して録音する</h2>
        <label class="toggle">
          <input type="checkbox" checked={recordOn} onChange={(event) => onRecordOn(event.currentTarget.checked)} />
          <span>カードを出している間を録り、あとで確かめてもらう（この端末だけ）</span>
        </label>
        <p class="hint">{RECORD_HINT}</p>
      </section>

      <section class="settings-group">
        <h2>答えのめやす</h2>
        <label class="toggle">
          <input type="checkbox" checked={judgeShown} onChange={(event) => onJudgeShown(event.currentTarget.checked)} />
          <span>めくったあとに、言えたかの決め方を出す（この端末だけ）</span>
        </label>
      </section>
    </>
  );
}
