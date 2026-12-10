// カードの画面を通して録る。カードを出している間だけマイクを開いて録り、止めたら WAV に直して、カードごとの時刻と一緒に送る。
// 練習の操作は変えない。録れなくても、カードはそのまま続けられる。
import { useEffect, useRef, useState } from "preact/hooks";
import type { CardCheckView } from "../domain/card-checks.ts";
import type { CardId, ReviewResult } from "../domain/cards.ts";
import { MIN_RECORDING_MS } from "../domain/recordings.ts";
import { SAMPLE_RATE } from "../domain/wav.ts";
import { FAILURE_TEXT, failureOf, sendCardCheck } from "./api.ts";
import { answerCard, endOf, flipCard, showCard, startTimeline, type Timeline } from "./card-timeline.ts";
import { closeMic, MicError, type MicProblem, openMic, startTake, type Take, toWav } from "./recorder.ts";

/**
 * 録る様子。`paused` は、しばらく何もしなかったか、上限の長さに届いたので止めたところ。次のカードからまた録る。
 * `blocked` は、マイクを使えなかったので、録らずに続けているところ。
 */
export type CheckRecorderState = "off" | "opening" | "recording" | "paused" | "blocked";

const MIC_TEXT: Readonly<Record<MicProblem, string>> = {
  denied: "マイクを使えなかったので、録らずに続ける。iPhone の設定で、このアプリのマイクを許す",
  unsupported: "このブラウザでは録れないので、録らずに続ける",
  failed: "マイクを開けなかったので、録らずに続ける",
};

interface Options {
  /** 通して録る設定。 */
  readonly on: boolean;
  /** 画面が見えていて、カードの画面（設定や確かめの結果でない）を出しているか。 */
  readonly live: boolean;
  /** 出しているカードと、その画面で何回目に出したか。同じカードをもう一度出したら、回が変わる。 */
  readonly shown: { readonly cardId: CardId; readonly turn: number } | null;
  /** 送れた。 */
  readonly onSent: (view: CardCheckView) => void;
  /** 知らせる文。マイクを使えなかったときと、送れなかったとき。 */
  readonly onNotice: (text: string) => void;
}

interface Active {
  readonly stream: MediaStream;
  readonly take: Take;
  /** 録り始めるまでは null。 */
  timeline: Timeline | null;
}

/**
 * 設定が on で、カードの画面にカードを出している間だけ録る。止めて送るのは、画面を離れた・アプリを閉じた・今日のカードが
 * 終わった・設定を off にした・しばらく何もしなかった・上限の長さか枚数に届いたとき。答えたカードが 1 枚もなければ送らない。
 */
export function useCardCheck({ on, live, shown, onSent, onNotice }: Options): {
  readonly state: CheckRecorderState;
  flip(cardId: CardId): void;
  answer(cardId: CardId, result: ReviewResult): void;
} {
  const [state, setState] = useState<CheckRecorderState>("off");
  const active = useRef<Active | null>(null);
  const opening = useRef(false);
  const blocked = useRef(false);
  /** しばらく何もしなかったか、長さの上限で止めたときに出していたカード。そのカードのうちは録り直さない。 */
  const pausedOn = useRef<string | null>(null);
  /** 出しているカードを、もうめくったか。録り始めたときにめくっていたカードは送らない。 */
  const flipped = useRef(false);
  /** 前の録音のマイクを閉じ終えるまで、次のマイクを開かない。 */
  const closed = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef({ on, live, shown, onSent, onNotice });
  latest.current = { on, live, shown, onSent, onNotice };
  const key = shown === null ? null : `${shown.cardId}:${shown.turn}`;
  const wanted = on && live && shown !== null;

  /** 止めて、答えたカードがあれば送る。 */
  const end = () => {
    const current = active.current;
    active.current = null;
    if (!current) return;
    const attempts = current.timeline?.attempts ?? [];
    const blob = current.take.stop();
    closed.current = blob.then(
      () => closeMic(current.stream),
      () => closeMic(current.stream),
    );
    if (attempts.length === 0) return;
    void (async () => {
      try {
        const wav = await toWav(await blob);
        if (((wav.length - 44) / 2 / SAMPLE_RATE) * 1000 < MIN_RECORDING_MS) return;
        latest.current.onSent(await sendCardCheck(wav, attempts));
      } catch (error) {
        latest.current.onNotice(`通して録った音を送れなかった。${FAILURE_TEXT[failureOf(error)]}`);
      }
    })();
  };

  const begin = async () => {
    opening.current = true;
    setState("opening");
    try {
      await closed.current;
      const stream = await openMic();
      const { on, live, shown } = latest.current;
      if (!on || !live || shown === null) return closeMic(stream);
      const take = startTake(stream);
      const current: Active = { stream, take, timeline: null };
      active.current = current;
      const at = await take.started;
      if (active.current !== current) return;
      current.timeline = startTimeline(at, flipped.current ? null : (latest.current.shown?.cardId ?? null));
      setState("recording");
    } catch (error) {
      end();
      blocked.current = true;
      setState("blocked");
      latest.current.onNotice(MIC_TEXT[error instanceof MicError ? error.problem : "failed"]);
    } finally {
      opening.current = false;
    }
  };

  // 設定を on にし直したら、使えなかったマイクも、もう一度開いてみる。
  useEffect(() => {
    if (on) blocked.current = false;
  }, [on]);

  // 出しているカードに付いていく。カードを出していなければ止めて送る。
  useEffect(() => {
    flipped.current = false;
    if (!wanted) {
      end();
      if (!blocked.current) setState("off");
      return;
    }
    const current = active.current;
    if (current?.timeline && shown) {
      current.timeline = showCard(current.timeline, shown.cardId, performance.now());
      return;
    }
    if (current || opening.current || blocked.current || pausedOn.current === key) return;
    pausedOn.current = null;
    void begin();
  }, [wanted, key]);

  // 画面を離れたら止めて送る。
  useEffect(() => () => end(), []);

  // 録っている間は、しばらく何もしなかったか、長さの上限に届いたかを見る。
  useEffect(() => {
    if (state !== "recording") return;
    const timer = setInterval(() => {
      const timeline = active.current?.timeline;
      const reason = timeline ? endOf(timeline, performance.now()) : null;
      if (reason !== "idle" && reason !== "long") return;
      pausedOn.current = key;
      end();
      setState("paused");
    }, 1000);
    return () => clearInterval(timer);
  }, [state, key]);

  return {
    state,
    flip(cardId) {
      flipped.current = true;
      const current = active.current;
      if (current?.timeline) current.timeline = flipCard(current.timeline, cardId, performance.now());
    },
    answer(cardId, result) {
      const current = active.current;
      if (!current?.timeline) return;
      current.timeline = answerCard(current.timeline, cardId, result, performance.now());
      // 上限の枚数か長さに近づいたら、ここで送り、次のカードから録り直す。
      if (endOf(current.timeline, performance.now()) === "full") end();
    },
  };
}
