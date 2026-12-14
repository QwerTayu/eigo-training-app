import { useEffect, useState } from "preact/hooks";
import {
  type CardCheckId,
  type CardCheckSummary,
  type CardCheckView,
  type CardVerdict,
  type CheckedCard,
  type CheckStage,
  checkStageOf,
  type Verdict,
} from "../domain/card-checks.ts";
import type { JobErrorReason } from "../domain/jobs.ts";
import { categoryName } from "../domain/mistakes.ts";
import { FAILURE_TEXT, type Failure, failureOf, fetchCardCheck, retryCardCheck } from "./api.ts";
import { checkLinkState, checkSummaryText, isWorking } from "./card-screen.ts";
import { useVisible } from "./practice-time.ts";
import { clock, shortDate } from "./recording-screen.ts";

const POLL_MS = 3000;

const NOTIFIED_KEY = "cards.checkNotified";
/** この端末で知らせた、いちばん新しい確かめ。覚えたものを読み書きできなくても、開いている間は同じ知らせを 2 度出さない。 */
let notifiedHere = 0;

/** 済んだか、できなかった確かめを、この端末でまだ知らせていなければ true にして、知らせたと覚える。 */
export function firstNotice(id: CardCheckId): boolean {
  let seen = notifiedHere;
  try {
    seen = Math.max(seen, Number(localStorage.getItem(NOTIFIED_KEY)) || 0);
  } catch {
    // プライベートブラウズなどで読めない。開いている間だけ覚える。
  }
  if (id <= seen) return false;
  notifiedHere = id;
  try {
    localStorage.setItem(NOTIFIED_KEY, String(id));
  } catch {
    // 書けなければ、開いている間だけ覚える。
  }
  return true;
}

/** カードの画面の、前回の確かめへのリンク。 */
export function CheckLink({ check }: { check: CardCheckSummary }) {
  const state = checkLinkState(check);
  return (
    <a class="check-link" href={`#cards/check/${check.id}`}>
      前回の確かめ
      {state && <span>・{state}</span>}
    </a>
  );
}

const JOB_ERROR_TEXT: Readonly<Record<JobErrorReason, string>> = {
  misconfigured: "設定が足りなかった。Worker の vars・secret・AI バインディングを確かめる",
  unreachable: "つながらなかったか、時間内に答えがなかった",
  providerError: "エラーが返ってきた",
  refused: "LLM が確かめるのを断った",
  badOutput: "答えの形が違った",
  duplicates: "前と同じ答えだった",
  noSpeech: "声が聞き取れなかった。マイクに近づいて話す",
  timedOut: "途中で止まり、やり直しても終わらなかった",
};

const VERDICT_NAME: Readonly<Record<Verdict, string>> = {
  ok: "通じる",
  "grammar-mistake": "文法の間違い",
  "meaning-off": "意味がずれた",
  "not-said": "言っていない",
};

type Load = { readonly kind: "loading" } | { readonly kind: "ready"; readonly view: CardCheckView } | { readonly kind: "failed"; readonly failure: Failure };

/** 確かめ 1 回の結果。文字にしている間と確かめている間は、見えているときだけ様子を見に行く。 */
export function CheckView({ id, onNotice }: { id: CardCheckId; onNotice: (text: string) => void }) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const visible = useVisible();
  const stage = load.kind === "ready" ? checkStageOf(load.view.check, load.view.job) : null;
  const working = stage !== null && isWorking(stage);

  const refresh = () =>
    fetchCardCheck(id).then(
      (view) => setLoad({ kind: "ready", view }),
      (error: unknown) => setLoad({ kind: "failed", failure: failureOf(error) }),
    );

  useEffect(() => {
    if (visible) void refresh();
  }, [visible]);

  useEffect(() => {
    if (!working || !visible) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [working, visible]);

  const retry = async () => {
    if (busy) return;
    setBusy(true);
    try {
      setLoad({ kind: "ready", view: await retryCardCheck(id) });
    } catch (error) {
      onNotice(FAILURE_TEXT[failureOf(error)]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main class="screen" aria-busy={load.kind === "loading"}>
      <header class="card-bar">
        <a class="back" href="#cards">
          戻る
        </a>
      </header>
      <h1>カードの確かめ</h1>
      {load.kind === "failed" && (
        <div class="message">
          <p>{FAILURE_TEXT[load.failure]}</p>
        </div>
      )}
      {load.kind === "ready" && stage && <Result view={load.view} stage={stage} busy={busy} onRetry={() => void retry()} />}
    </main>
  );
}

function Result({ view, stage, busy, onRetry }: { view: CardCheckView; stage: CheckStage; busy: boolean; onRetry: () => void }) {
  const { check, job } = view;
  const error = job?.status === "failed" ? job.error : null;
  return (
    <>
      <p class="check-meta">
        {shortDate(check.day)}・{check.cards.length} 枚・{clock(check.durationMs)}
      </p>
      {stage === "transcribing" && <Waiting text="録った音を文字にしている" />}
      {stage === "judging" && <Waiting text={job?.provider === "qwen" ? "確かめている。数分かかることがある" : "確かめている。1 分ほどかかることがある"} />}
      {(stage === "transcribeFailed" || stage === "judgeFailed") && (
        <p class="check-summary">
          {stage === "transcribeFailed" ? "文字にできなかった。" : "確かめられなかった。"}
          {error && JOB_ERROR_TEXT[error.reason]}
        </p>
      )}
      {check.verdicts && (
        <>
          <p class="check-summary">{checkSummaryText(check.cards, check.verdicts)}</p>
          <ol class="checks">
            {check.cards.map((card, i) => {
              const verdict = check.verdicts?.[i];
              return verdict && <CheckItem key={i} card={card} verdict={verdict} />;
            })}
          </ol>
          <p class="hint">言った英語は、音声認識で文字にしたもの。聞き違えていることがある。</p>
        </>
      )}
      {(stage === "transcribeFailed" || stage === "judgeFailed") && error?.reason !== "noSpeech" && (
        <button type="button" class="next stock" aria-disabled={busy} onClick={onRetry}>
          {stage === "transcribeFailed" ? "もう一度文字にする" : "もう一度確かめる"}
        </button>
      )}
    </>
  );
}

function CheckItem({ card, verdict }: { card: CheckedCard; verdict: CardVerdict }) {
  return (
    <li class="check-item">
      <p class="check-ja">{card.ja}</p>
      {verdict.verdict === "grammar-mistake" || verdict.verdict === "meaning-off" ? (
        <p class="check-said" lang="en">
          <del>{verdict.said}</del>
          <span class="visually-hidden">を</span>
          <ins>{verdict.corrected}</ins>
          <span class="visually-hidden">に直す</span>
        </p>
      ) : verdict.said === "" ? (
        <p class="check-said check-none">聞き取れなかった</p>
      ) : (
        <p class="check-said" lang="en">
          {verdict.said}
        </p>
      )}
      <p class="check-tags">
        <span class="kind">{VERDICT_NAME[verdict.verdict]}</span>
        {verdict.verdict === "grammar-mistake" && <span class="kind">{categoryName(verdict.category)}</span>}
        <span>自分の答え：{card.result === "said" ? "言えた" : "もう一度"}</span>
      </p>
      {(verdict.verdict === "grammar-mistake" || verdict.verdict === "meaning-off") && verdict.reason && <p class="why-note">{verdict.reason}</p>}
      {verdict.returned && <p class="check-returned">もう一度に戻した。カードの画面に、また出る</p>}
      <p class="check-model">
        見本 <span lang="en">{card.en}</span>
      </p>
    </li>
  );
}

function Waiting({ text }: { text: string }) {
  return (
    <div class="review-wait">
      <p>{text}</p>
      <span class="writing" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
    </div>
  );
}
