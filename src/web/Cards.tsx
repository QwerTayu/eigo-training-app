import type { ComponentChildren, Ref } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  type Card,
  type CardId,
  CARDS_PER_BATCH,
  type CardSession,
  IDLE_LIMIT_MS,
  type ReviewResult,
  sessionMinutes,
} from "../domain/cards.ts";
import type { JobErrorReason } from "../domain/jobs.ts";
import { FAILURE_TEXT, type Failure, failureOf, fetchCards, fetchJob, generateCards, logMinutes, reviewCard } from "./api.ts";
import { afterAnswer, type CardScreen, screenOf } from "./card-screen.ts";
import { CheckIcon } from "./icons.tsx";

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

export function Cards() {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [flipped, setFlipped] = useState<CardId | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const visible = useVisible();
  const flipButton = useRef<HTMLButtonElement>(null);
  const english = useRef<HTMLParagraphElement>(null);
  /** 答えたあとに、次のカードの「めくる」へフォーカスを移す。 */
  const focusNext = useRef(false);
  /** 答えの送り直しの番号。届いた答えが、いちばん新しい答えのものなら使う。 */
  const answered = useRef(0);

  const screen = load.kind === "ready" ? screenOf(load.session) : null;
  const card = screen?.kind === "card" ? screen.card : null;
  const practice = useMinutesLog(load.kind === "ready" ? load.session.logTo : null, visible && card !== null, (minutes, failure) =>
    setNotice(failure ? FAILURE_TEXT[failure] : `${minutes} 分を記録した`),
  );

  const refresh = () =>
    fetchCards().then(
      (session) => setLoad({ kind: "ready", session }),
      (error: unknown) => setLoad({ kind: "failed", failure: failureOf(error) }),
    );

  // 開き直したときに、閉じている間に終わった仕事のカードを出す。
  useEffect(() => {
    if (visible) void refresh();
  }, [visible]);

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
    if (flipped !== null && flipped === card?.id) english.current?.focus({ preventScroll: true });
  }, [flipped]);

  useEffect(() => {
    if (focusNext.current) flipButton.current?.focus({ preventScroll: true });
    focusNext.current = false;
  }, [card?.id]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const flip = (card: Card) => {
    practice.touch();
    setFlipped(card.id);
  };

  const answer = (card: Card, result: ReviewResult) => {
    if (load.kind !== "ready") return;
    practice.touch(true);
    focusNext.current = true;
    const ticket = ++answered.current;
    const before = load.session;
    setLoad({ kind: "ready", session: afterAnswer(before, card.id, result) });
    reviewCard(card.id, result).then(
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
    } catch (error) {
      setNotice(FAILURE_TEXT[failureOf(error)]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <main class="screen" aria-busy={load.kind === "loading"}>
        {screen && (
          <Screen
            screen={screen}
            flipped={card !== null && flipped === card.id}
            busy={busy}
            refs={{ flipButton, english }}
            onFlip={flip}
            onAnswer={answer}
            onGenerate={() => void generate()}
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
  readonly flipped: boolean;
  readonly busy: boolean;
  readonly refs: { readonly flipButton: Ref<HTMLButtonElement>; readonly english: Ref<HTMLParagraphElement> };
  readonly onFlip: (card: Card) => void;
  readonly onAnswer: (card: Card, result: ReviewResult) => void;
  readonly onGenerate: () => void;
}

function Screen({ screen, flipped, busy, refs, onFlip, onAnswer, onGenerate }: ScreenProps) {
  switch (screen.kind) {
    case "card": {
      const { card, cleared, total } = screen;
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
          </header>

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
              </div>
            )}
          </article>

          {flipped ? (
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
        <Status title="文を作っている">
          <p>
            場面に合わせて、日本語と英語の文を {job.input.count} 組作る。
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
          <Status title="文を作れなかった">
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
          <Status title="まだカードがない">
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
          <Status title="今日のカードは終わり">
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

function Status({ title, children }: { title: string; children: ComponentChildren }) {
  return (
    <>
      <h1>カード</h1>
      <section class="status">
        <h2>{title}</h2>
        {children}
      </section>
    </>
  );
}

/** 画面が見えているか。ホーム画面のアプリを閉じたり、ほかのアプリに移ったりすると false。 */
function useVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const follow = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", follow);
    return () => document.removeEventListener("visibilitychange", follow);
  }, []);
  return visible;
}

/**
 * カードを出していて画面が見えている間を、練習した時間として数える。操作のない間は IDLE_LIMIT_MS までしか数えない。
 * 今日の分が終わったとき、画面を離れたとき、アプリを閉じたときに、結び付いた練習へ分を記録する。
 */
function useMinutesLog(
  itemId: string | null,
  active: boolean,
  onLogged: (minutes: number, failure: Failure | null) => void,
): { touch(reviewed?: boolean): void } {
  const segment = useRef<{ activeMs: number; last: number; reviewed: number } | null>(null);
  const notify = useRef(onLogged);
  notify.current = onLogged;

  useEffect(() => {
    if (!active || itemId === null) return;
    segment.current = { activeMs: 0, last: performance.now(), reviewed: 0 };
    return () => {
      const current = segment.current;
      segment.current = null;
      if (!current) return;
      const minutes = sessionMinutes(current.activeMs + Math.min(performance.now() - current.last, IDLE_LIMIT_MS), current.reviewed);
      if (minutes === 0) return;
      logMinutes(itemId, minutes).then(
        () => notify.current(minutes, null),
        (error: unknown) => notify.current(minutes, failureOf(error)),
      );
    };
  }, [active, itemId]);

  return {
    touch(reviewed = false) {
      const current = segment.current;
      if (!current) return;
      const now = performance.now();
      current.activeMs += Math.min(now - current.last, IDLE_LIMIT_MS);
      current.last = now;
      if (reviewed) current.reviewed++;
    },
  };
}
