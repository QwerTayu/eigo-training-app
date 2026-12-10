import type { ComponentChildren, Ref } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { AgainReason, CardReply } from "../domain/again-reasons.ts";
import { type CardCheckSummary, checkStageOf, summaryOfCheck } from "../domain/card-checks.ts";
import { type Card, type CardId, CARDS_PER_BATCH, type CardSession, type ReviewResult } from "../domain/cards.ts";
import { grammarOf } from "../domain/grammar.ts";
import { isOpen, type JobErrorReason } from "../domain/jobs.ts";
import { FAILURE_TEXT, type Failure, failureOf, fetchCardCheck, fetchCards, fetchJob, generateCards, reviewCard } from "./api.ts";
import { CheckLink, CheckView, firstNotice } from "./CardCheck.tsx";
import { type CheckRecorderState, useCardCheck } from "./card-check-recorder.ts";
import { CardSettings } from "./CardSettings.tsx";
import { afterAnswer, batchText, type CardScreen, checkInHash, checkNotice, isWorking, levelChangeText, screenOf } from "./card-screen.ts";
import { CheckIcon } from "./icons.tsx";
import { useMinutesLog, useVisible } from "./practice-time.ts";
import { WhyAgain } from "./WhyAgain.tsx";

/** 出しているカードを、どこまで進めたか。めくったら `back`、もう一度を押して、わけを聞いている間は `why`。 */
type Turned = { readonly cardId: CardId; readonly step: "back" | "why" };

type Load =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly session: CardSession }
  | { readonly kind: "failed"; readonly failure: Failure };

const POLL_MS = 3000;
const NOTICE_MS = 6000;

const JOB_ERROR_TEXT: Readonly<Record<JobErrorReason, string>> = {
  misconfigured: "LLM の設定が足りなかった。Worker の vars と secret を確かめる",
  unreachable: "LLM につながらなかったか、時間内に答えがなかった",
  providerError: "LLM がエラーを返した",
  refused: "LLM が文を作るのを断った",
  badOutput: "LLM の答えの形が違った",
  duplicates: "作った文が、どれも前からある文と同じだった",
  noSpeech: "声が聞き取れなかった",
  timedOut: "途中で止まり、やり直しても終わらなかった",
};

const CARD_SETTINGS_HASH = "#cards/settings";

export function Cards() {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [turned, setTurned] = useState<Turned | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [judgeShown, setJudgeShown] = useDeviceFlag(JUDGE_KEY, true, "hidden");
  const [recordOn, setRecordOn] = useDeviceFlag(RECORD_KEY, false, "on");
  /** 答えた回数。残りが 1 枚で同じカードをまた出すときも、出し直したと分かるようにする。 */
  const [turn, setTurn] = useState(0);
  // 設定の画面の「カードの画面の設定で変える」は、`#cards/settings` で開く。
  const [settingsOpen, setSettingsOpen] = useState(() => location.hash === CARD_SETTINGS_HASH);
  // 確かめの結果は `#cards/check/<id>` で開く。
  const [checkId, setCheckId] = useState(() => checkInHash(location.hash));
  const visible = useVisible();
  const flipButton = useRef<HTMLButtonElement>(null);
  const english = useRef<HTMLParagraphElement>(null);
  /** 答えたあとに、次のカードの「めくる」へフォーカスを移す。 */
  const focusNext = useRef(false);
  /** 答えの送り直しの番号。届いた答えが、いちばん新しい答えのものなら使う。 */
  const answered = useRef(0);
  /** 今の画面の「設定」。設定を閉じたら、ここへフォーカスを戻す。 */
  const settingsButton = useRef<HTMLButtonElement>(null);
  const settingsWasOpen = useRef(false);

  const screen = load.kind === "ready" ? screenOf(load.session) : null;
  const card = screen?.kind === "card" ? screen.card : null;
  const step = card !== null && turned?.cardId === card.id ? turned.step : null;
  const practice = useMinutesLog(load.kind === "ready" ? load.session.logTo : null, visible && card !== null, (minutes, failure) =>
    setNotice(failure ? FAILURE_TEXT[failure] : `${minutes} 分を記録した`),
  );
  const recorder = useCardCheck({
    on: recordOn,
    live: visible && !settingsOpen && checkId === null,
    shown: card === null ? null : { cardId: card.id, turn },
    onSent: (view) =>
      setLoad((current) => (current.kind === "ready" ? { kind: "ready", session: { ...current.session, check: summaryOfCheck(view) } } : current)),
    onNotice: setNotice,
  });

  const refresh = () =>
    fetchCards().then(
      (session) => setLoad({ kind: "ready", session }),
      (error: unknown) => setLoad({ kind: "failed", failure: failureOf(error) }),
    );

  // 開き直したときに、閉じている間に終わった仕事のカードを出す。
  useEffect(() => {
    if (visible) void refresh();
  }, [visible]);

  useEffect(() => {
    const follow = () => setCheckId(checkInHash(location.hash));
    addEventListener("hashchange", follow);
    return () => removeEventListener("hashchange", follow);
  }, []);

  // 確かめている間は、見えているときだけ様子を見に行き、済んだら、戻したカードの入った今日のカードを読み直す。
  const latestCheck = load.kind === "ready" ? load.session.check : null;
  const checking = latestCheck !== null && isWorking(latestCheck.stage) ? latestCheck.id : null;
  useEffect(() => {
    if (checking === null || !visible) return;
    const timer = setInterval(async () => {
      const view = await fetchCardCheck(checking).catch(() => null);
      if (view && !isWorking(checkStageOf(view.check, view.job))) void refresh();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [checking, visible]);

  // 済んだか、できなかった確かめを、この端末で 1 度だけ知らせる。
  useEffect(() => {
    if (latestCheck && !isWorking(latestCheck.stage) && firstNotice(latestCheck.id)) setNotice(checkNotice(latestCheck));
  }, [latestCheck?.id, latestCheck?.stage]);

  // 文を作っている間は、見えているときだけ仕事の様子を見に行く。
  const generating = screen?.kind === "generating" ? screen.job.id : null;
  useEffect(() => {
    if (generating === null || !visible) return;
    const timer = setInterval(async () => {
      const job = await fetchJob(generating).catch(() => null);
      if (job && job.status !== "queued" && job.status !== "running") void refresh();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [generating, visible]);

  useEffect(() => {
    if (step === "back") english.current?.focus({ preventScroll: true });
  }, [turned]);

  useEffect(() => {
    if (focusNext.current) flipButton.current?.focus({ preventScroll: true });
    focusNext.current = false;
  }, [card?.id, turn]);

  useEffect(() => {
    if (!settingsOpen && settingsWasOpen.current) settingsButton.current?.focus({ preventScroll: true });
    settingsWasOpen.current = settingsOpen;
  }, [settingsOpen]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const flip = (card: Card) => {
    practice.touch();
    recorder.flip(card.id);
    // めくったあとやわけを聞いている間に表を押しても、そのまま。
    setTurned((current) => (current?.cardId === card.id ? current : { cardId: card.id, step: "back" }));
  };

  /** 言えたなら、すぐ送る。もう一度なら、わけを聞いてから送る。答えた時刻は、どちらも押したとき。 */
  const answer = (card: Card, result: ReviewResult) => {
    practice.touch(true);
    recorder.answer(card.id, result);
    if (result === "said") send(card, { result });
    else setTurned({ cardId: card.id, step: "why" });
  };

  const send = (card: Card, reply: CardReply) => {
    if (load.kind !== "ready") return;
    practice.touch();
    focusNext.current = true;
    // 次のカードを表から出す。残りが 1 枚で「もう一度」にしたときは、同じカードを表に戻す。
    setTurned(null);
    setTurn((count) => count + 1);
    const ticket = ++answered.current;
    const before = load.session;
    setLoad({ kind: "ready", session: afterAnswer(before, card.id, reply.result) });
    reviewCard(card.id, reply).then(
      (session) => ticket === answered.current && setLoad({ kind: "ready", session }),
      (error: unknown) => {
        setNotice(FAILURE_TEXT[failureOf(error)]);
        void refresh();
      },
    );
  };

  const generate = async () => {
    if (busy || load.kind !== "ready") return;
    setBusy(true);
    try {
      const job = await generateCards();
      setLoad({ kind: "ready", session: { ...load.session, job } });
      const changed = levelChangeText(job.input);
      if (changed) setNotice(changed);
    } catch (error) {
      setNotice(FAILURE_TEXT[failureOf(error)]);
    } finally {
      setBusy(false);
    }
  };

  /** 設定を閉じる。`#cards/settings` で開いていたら、読み込み直しても開かないように `#cards` に戻す。 */
  const closeSettings = () => {
    setSettingsOpen(false);
    if (location.hash === CARD_SETTINGS_HASH) history.replaceState(null, "", "#cards");
  };

  /** まだ出していないカードを捨てて作り直し、設定を閉じて、作っている様子かカードを出す。 */
  const replaceUnseen = async () => {
    if (busy || load.kind !== "ready") return;
    const { replaceable } = load.session;
    setBusy(true);
    try {
      const job = await generateCards(true);
      closeSettings();
      setNotice([`${replaceable} 枚を捨てて、作り直している`, levelChangeText(job.input)].filter(Boolean).join("。"));
      await refresh();
    } catch (error) {
      setNotice(FAILURE_TEXT[failureOf(error)]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {checkId !== null ? (
        <CheckView id={checkId} key={checkId} onNotice={setNotice} />
      ) : (
        <main class="screen" aria-busy={load.kind === "loading"}>
          {settingsOpen && load.kind === "ready" && (
            <CardSettings
              replaceable={load.session.replaceable}
              generating={load.session.job !== null && isOpen(load.session.job)}
              busy={busy}
              judgeShown={judgeShown}
              onJudgeShown={setJudgeShown}
              recordOn={recordOn}
              onRecordOn={(on) => {
                setRecordOn(on);
                setNotice(on ? "通して録る。カードを出すと録り始める" : "通して録るのをやめた");
              }}
              onReplace={() => void replaceUnseen()}
              onClose={closeSettings}
              onNotice={setNotice}
            />
          )}
          {!settingsOpen && screen && (
            <Screen
              screen={screen}
              step={step}
              judgeShown={judgeShown}
              recording={recorder.state}
              check={load.kind === "ready" ? load.session.check : null}
              busy={busy}
              refs={{ flipButton, english, settings: settingsButton }}
              onFlip={flip}
              onAnswer={answer}
              onReason={(card, reason) => send(card, { result: "again", reason })}
              onGenerate={() => void generate()}
              onSettings={() => setSettingsOpen(true)}
              onHideJudge={() => {
                setJudgeShown(false);
                english.current?.focus({ preventScroll: true });
              }}
            />
          )}
          {load.kind === "failed" && (
            <div class="message">
              <p>{FAILURE_TEXT[load.failure]}</p>
              <button type="button" class="plain stock" onClick={() => location.reload()}>
                読み込み直す
              </button>
            </div>
          )}
        </main>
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

interface ScreenProps {
  readonly screen: CardScreen;
  /** 出しているカードを、どこまで進めたか。めくる前は null。 */
  readonly step: Turned["step"] | null;
  /** めくったあとに、答えのめやすを出すか。 */
  readonly judgeShown: boolean;
  /** 通して録っている様子。 */
  readonly recording: CheckRecorderState;
  /** いちばん新しい確かめ。 */
  readonly check: CardCheckSummary | null;
  readonly busy: boolean;
  readonly refs: {
    readonly flipButton: Ref<HTMLButtonElement>;
    readonly english: Ref<HTMLParagraphElement>;
    readonly settings: Ref<HTMLButtonElement>;
  };
  readonly onFlip: (card: Card) => void;
  readonly onAnswer: (card: Card, result: ReviewResult) => void;
  readonly onReason: (card: Card, reason: AgainReason | null) => void;
  readonly onGenerate: () => void;
  readonly onSettings: () => void;
  readonly onHideJudge: () => void;
}

function Screen(props: ScreenProps) {
  const { screen, step, judgeShown, recording, check, busy, refs, onFlip, onAnswer, onReason, onGenerate, onSettings, onHideJudge } = props;
  const line = <CheckLine state={recording} check={check} />;
  switch (screen.kind) {
    case "card": {
      const { card, cleared, total } = screen;
      const flipped = step !== null;
      return (
        <>
          <h1 class="visually-hidden">カード</h1>
          <header class="card-bar">
            <a class="back" href="#today">
              戻る
            </a>
            <div
              class="meter"
              role="progressbar"
              aria-label="今日のカードの進み"
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={cleared}
            >
              <span style={`--done: ${cleared / total}`} />
            </div>
            <span class="count">
              {cleared} / {total}
            </span>
            <button type="button" class="text-button settings-button" ref={refs.settings} onClick={onSettings}>
              設定
            </button>
          </header>
          {line}

          <article class="flash" key={card.id}>
            <div class="flash-front graph" onClick={() => onFlip(card)}>
              <span class="scene">{card.scene}</span>
              <p class="flash-ja">{card.ja}</p>
            </div>
            {flipped && (
              <div class="flash-back">
                <span class="flash-label">英語</span>
                <p class="flash-en" lang="en" tabIndex={-1} ref={refs.english}>
                  {card.en}
                </p>
                <CardNotes card={card} />
              </div>
            )}
          </article>

          {step === "back" && judgeShown && <Judge onHide={onHideJudge} />}
          {step === "why" ? (
            <WhyAgain en={card.en} onReason={(reason) => onReason(card, reason)} />
          ) : flipped ? (
            <div class="answers">
              <button type="button" class="answer stock" onClick={() => onAnswer(card, "again")}>
                もう一度
              </button>
              <button type="button" class="next stock" onClick={() => onAnswer(card, "said")}>
                言えた
              </button>
            </div>
          ) : (
            <button type="button" class="next stock" ref={refs.flipButton} onClick={() => onFlip(card)}>
              めくる
            </button>
          )}
        </>
      );
    }
    case "generating": {
      const { job } = screen;
      return (
        <Status settings={{ ref: refs.settings, onClick: onSettings }} line={line} title="文を作っている">
          <p>
            {batchText(job.input)}
            {job.provider === "qwen" ? "数分かかることがある。" : "1 分ほどかかることがある。"}
          </p>
          <p>アプリを閉じても作り続け、次に開いたときにカードが出る。</p>
          <span class="writing" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        </Status>
      );
    }
    case "failed":
      return (
        <>
          <Status settings={{ ref: refs.settings, onClick: onSettings }} line={line} title="文を作れなかった">
            <p>{JOB_ERROR_TEXT[screen.error.reason]}</p>
            <p class="detail" lang="en">
              {screen.error.detail}
            </p>
          </Status>
          <button type="button" class="next stock" aria-disabled={busy} onClick={onGenerate}>
            もう一度作る
          </button>
        </>
      );
    case "empty":
      return (
        <>
          <Status settings={{ ref: refs.settings, onClick: onSettings }} line={line} title="まだカードがない">
            <p>設定の場面に合わせて、日本語と英語の文を {CARDS_PER_BATCH} 組作る。1 分ほどかかることがある。</p>
          </Status>
          <button type="button" class="next stock" aria-disabled={busy} onClick={onGenerate}>
            文を作る
          </button>
        </>
      );
    case "done":
      return (
        <>
          <Status settings={{ ref: refs.settings, onClick: onSettings }} line={line} title="今日のカードは終わり">
            <p class="done-line">
              <CheckIcon />
              今日言えたカード {screen.cleared} 枚
            </p>
            <p>まだ出していない新しいカードは {screen.unseen} 枚。言えたカードは、間を空けてまた出る。</p>
          </Status>
          {screen.canAdd && (
            <button type="button" class="plain stock add" aria-disabled={busy} onClick={onGenerate}>
              文を足す
            </button>
          )}
        </>
      );
  }
}

/**
 * めくったカードの、英語の下の欄。別の言い方・文法・言い回しと、録音の間違いから作ったカードならその間違い。
 * 裏の欄を足す前のカードには出さない。
 */
function CardNotes({ card: { alt, grammar, phrase, origin } }: { card: Card }) {
  if (alt === null && grammar === null && phrase === null && origin === null) return null;
  return (
    <dl class="flash-notes">
      {alt !== null && (
        <div>
          <dt>別の言い方</dt>
          <dd lang="en" class="notes-en">
            {alt}
          </dd>
        </div>
      )}
      {grammar !== null && (
        <div>
          <dt>文法</dt>
          <dd>
            <b>{grammarOf(grammar.id).name}</b>
            {grammar.rule !== null && <span>{grammar.rule}</span>}
          </dd>
        </div>
      )}
      {phrase !== null && (
        <div>
          <dt>言い回し</dt>
          <dd>
            <b lang="en">{phrase.en}</b>
            <span>{phrase.ja}</span>
          </dd>
        </div>
      )}
      {origin !== null && (
        <div class="origin">
          <dt>録音</dt>
          <dd>
            <del lang="en">{origin.said}</del>
            <span>{origin.why}</span>
            <a href={`#recording/${origin.recordingId}`}>録音で直した言い方</a>
          </dd>
        </div>
      )}
    </dl>
  );
}

const RECORDER_TEXT: Readonly<Record<Exclude<CheckRecorderState, "off">, string>> = {
  opening: "マイクを開いている",
  recording: "通して録っている",
  paused: "止めた。次のカードから録る",
  blocked: "マイクなしで続けている",
};

/** 通して録っている様子と、前回の確かめへのリンク。どちらもなければ出さない。 */
function CheckLine({ state, check }: { state: CheckRecorderState; check: CardCheckSummary | null }) {
  if (state === "off" && check === null) return null;
  return (
    <div class="check-line">
      {state !== "off" && (
        <p class="recorder-state">
          {state === "recording" && <span class="live" aria-hidden="true" />}
          {RECORDER_TEXT[state]}
        </p>
      )}
      {check && <CheckLink check={check} />}
    </div>
  );
}

/** 言えたか、もう一度かの決め方。答えのボタンのすぐ上に出す。 */
function Judge({ onHide }: { onHide: () => void }) {
  return (
    <section class="judge" aria-labelledby="judge-title">
      <div class="judge-head">
        <h2 id="judge-title">答えのめやす</h2>
        <button type="button" class="text-button" onClick={onHide}>
          隠す
        </button>
      </div>
      <dl>
        <div>
          <dt>言えた</dt>
          <dd>意味が通じ、文法の間違いがなく、3&nbsp;秒ほどで言い始められた。言い方は違ってよい</dd>
        </div>
        <div>
          <dt>もう一度</dt>
          <dd>詰まった。文法を間違えた（時制・冠詞・語順など）。意味が変わった</dd>
        </div>
      </dl>
    </section>
  );
}

interface StatusProps {
  readonly title: string;
  readonly children: ComponentChildren;
  /** 見出しの下に置く、通して録っている様子と、前回の確かめへのリンク。 */
  readonly line: ComponentChildren;
  readonly settings: { readonly ref: Ref<HTMLButtonElement>; readonly onClick: () => void };
}

function Status({ title, children, line, settings }: StatusProps) {
  return (
    <>
      <div class="masthead">
        <h1>カード</h1>
        <button type="button" class="text-button settings-button" ref={settings.ref} onClick={settings.onClick}>
          設定
        </button>
      </div>
      {line}
      <section class="status">
        <h2>{title}</h2>
        {children}
      </section>
    </>
  );
}

/** 答えのめやすを出すか。隠すと "hidden" を書く。 */
const JUDGE_KEY = "cards.judge";
/** 通して録るか。録ると "on" を書く。 */
const RECORD_KEY = "cards.record";

/**
 * この端末のブラウザにだけ覚える、カードの画面の入り切り。初めの値（`initial`）と違うときだけ `marker` を書く。
 * 覚えたものを読めなければ初めの値にし、書けなければ、開いている間だけ変える。
 */
function useDeviceFlag(key: string, initial: boolean, marker: string): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key) === marker ? !initial : initial;
    } catch {
      return initial;
    }
  });
  const change = (next: boolean) => {
    setValue(next);
    try {
      if (next === initial) localStorage.removeItem(key);
      else localStorage.setItem(key, marker);
    } catch {
      // プライベートブラウズなどで書けない。開いている間だけ変える。
    }
  };
  return [value, change];
}
