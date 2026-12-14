import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { JobErrorReason } from "../domain/jobs.ts";
import { categoryName } from "../domain/mistakes.ts";
import {
  MAX_RECORDING_MS,
  MIN_RECORDING_MS,
  PREP_SECONDS,
  type RecordingId,
  type RecordingStage,
  type RecordingsView,
  type RecordingView,
  stageOf,
} from "../domain/recordings.ts";
import type { PictureId, PictureView } from "../domain/pictures.ts";
import type { Topic } from "../domain/settings.ts";
import type { Source } from "../domain/sources.ts";
import { SAMPLE_RATE } from "../domain/wav.ts";
import {
  FAILURE_TEXT,
  type Failure,
  failureOf,
  fetchPicture,
  fetchRecording,
  fetchRecordings,
  pictureUrl,
  retryRecording,
  sendRecording,
  skipPicture,
  skipReview,
} from "./api.ts";
import { shortUrl } from "./format.ts";
import { takeSource } from "./handoff.ts";
import { CheckIcon } from "./icons.tsx";
import { useMinutesLog, useVisible } from "./practice-time.ts";
import { closeMic, MicError, type MicProblem, openMic, startTake, type Take, toWav } from "./recorder.ts";
import { type Better, clock, diffRewrite, improved, shortDate } from "./recording-screen.ts";

type Load<T> = { readonly kind: "loading" } | { readonly kind: "ready"; readonly value: T } | { readonly kind: "failed"; readonly failure: Failure };

const POLL_MS = 3000;
const NOTICE_MS = 6000;
const TICK_MS = 200;

/** `#recording/12` なら 12。 */
function recordingInHash(): RecordingId | null {
  const match = /^#recording\/(\d{1,15})$/.exec(location.hash);
  return match ? (Number(match[1]) as RecordingId) : null;
}

/**
 * 録音の画面。`#recording` はお題を選んで録るところ、`#recording/<id>` はその録音の数と添削。
 * 録り始めてから画面を離れるまでを、結び付いた練習（見本では「録音して添削」）の分として記録する。
 * 今日の画面のシートで教材の URL を書いてから開いたときは、この画面を離れるまで、録音と記録にその教材を付ける。
 */
export function Recording() {
  const [id, setId] = useState(recordingInHash);
  const [logTo, setLogTo] = useState<string | null>(null);
  const [engaged, setEngaged] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [source, setSource] = useState(takeSource);
  const visible = useVisible();
  const practice = useMinutesLog(
    logTo,
    visible && engaged,
    (minutes, failure) => setNotice(failure ? FAILURE_TEXT[failure] : `${minutes} 分を記録した`),
    source,
  );

  useEffect(() => {
    const follow = () => setId(recordingInHash());
    addEventListener("hashchange", follow);
    return () => removeEventListener("hashchange", follow);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  /** 録り始めた、止めた、送った。`sent` は送り終えたとき。 */
  const onActivity = (sent = false) => {
    setEngaged(true);
    practice.touch(sent);
  };

  return (
    <>
      {id === null ? (
        <Studio source={source} onClearSource={() => setSource(null)} onView={(view) => setLogTo(view.logTo)} onActivity={onActivity} />
      ) : (
        <TakeView id={id} key={id} />
      )}
      <Notice text={notice} />
    </>
  );
}

/** 録る流れ。測るお題は、頭の中で準備する 30 秒のあとに録り始め、止めたらすぐ送る。練習のお題は、止めたあと録り直せる。 */
type Flow =
  | { readonly step: "choose" }
  | { readonly step: "opening"; readonly topic: Topic }
  | { readonly step: "prep"; readonly topic: Topic; readonly stream: MediaStream; readonly endsAt: number }
  | { readonly step: "recording"; readonly topic: Topic; readonly stream: MediaStream; readonly take: Take; readonly startedAt: number }
  | { readonly step: "converting"; readonly topic: Topic }
  | { readonly step: "review"; readonly topic: Topic; readonly wav: Uint8Array<ArrayBuffer> }
  | { readonly step: "sending"; readonly topic: Topic; readonly wav: Uint8Array<ArrayBuffer> }
  | { readonly step: "unsent"; readonly topic: Topic; readonly wav: Uint8Array<ArrayBuffer>; readonly failure: Failure }
  | { readonly step: "micFailed"; readonly problem: MicProblem | "unreadable" };

const MIC_TEXT: Readonly<Record<MicProblem | "unreadable", string>> = {
  denied: "マイクを使えなかった。iPhone の設定で、このアプリのマイクを許す",
  unsupported: "このブラウザでは録音できない",
  failed: "マイクを開けなかった。ほかのアプリがマイクを使っていないか確かめる",
  unreadable: "録った音を読めなかった。もう一度録る",
};

const wavMs = (wav: Uint8Array) => Math.round(((wav.length - 44) / 2 / SAMPLE_RATE) * 1000);

function Studio({
  source,
  onClearSource,
  onView,
  onActivity,
}: {
  source: Source | null;
  onClearSource: () => void;
  onView: (view: RecordingsView) => void;
  onActivity: (sent?: boolean) => void;
}) {
  const [load, setLoad] = useState<Load<RecordingsView>>({ kind: "loading" });
  const [chosen, setChosen] = useState<string | null>(null);
  const [flow, setFlow] = useState<Flow>({ step: "choose" });
  const [now, setNow] = useState(() => performance.now());
  const [notice, setNotice] = useState<string | null>(null);
  const [picture, setPicture] = useState<PictureView | null>(null);
  const visible = useVisible();
  /** 開いているマイク。画面を離れたら閉じる。 */
  const mic = useRef<MediaStream | null>(null);

  useEffect(() => {
    if (flow.step !== "choose" || !visible) return;
    fetchRecordings().then(
      (value) => {
        setLoad({ kind: "ready", value });
        onView(value);
      },
      (error: unknown) => setLoad({ kind: "failed", failure: failureOf(error) }),
    );
  }, [flow.step, visible]);

  useEffect(() => () => mic.current && closeMic(mic.current), []);

  useEffect(() => {
    if (flow.step !== "prep" && flow.step !== "recording") return;
    const timer = setInterval(() => setNow(performance.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [flow.step]);

  // 準備の 30 秒が終わったら録り始め、上限の長さに届いたら止める。
  useEffect(() => {
    if (flow.step === "prep" && now >= flow.endsAt) begin(flow.topic, flow.stream);
    if (flow.step === "recording" && now - flow.startedAt >= MAX_RECORDING_MS) void stop(flow);
  }, [now]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const release = () => {
    if (mic.current) closeMic(mic.current);
    mic.current = null;
  };

  async function start(topic: Topic) {
    onActivity();
    setFlow({ step: "opening", topic });
    try {
      mic.current = await openMic();
    } catch (error) {
      return setFlow({ step: "micFailed", problem: error instanceof MicError ? error.problem : "failed" });
    }
    const at = performance.now();
    setNow(at);
    if (topic.measured) setFlow({ step: "prep", topic, stream: mic.current, endsAt: at + PREP_SECONDS * 1000 });
    else begin(topic, mic.current);
  }

  function begin(topic: Topic, stream: MediaStream) {
    onActivity();
    const at = performance.now();
    setNow(at);
    setFlow({ step: "recording", topic, stream, take: startTake(stream), startedAt: at });
  }

  async function stop({ topic, take }: Extract<Flow, { step: "recording" }>) {
    onActivity();
    setFlow({ step: "converting", topic });
    let wav: Uint8Array<ArrayBuffer>;
    try {
      wav = await toWav(await take.stop());
    } catch {
      return setFlow({ step: "micFailed", problem: "unreadable" });
    } finally {
      release();
    }
    if (wavMs(wav) < MIN_RECORDING_MS) {
      setNotice("1 秒より短いので、送らなかった");
      return setFlow({ step: "choose" });
    }
    if (topic.measured) void send(topic, wav);
    else setFlow({ step: "review", topic, wav });
  }

  async function send(topic: Topic, wav: Uint8Array<ArrayBuffer>) {
    setFlow({ step: "sending", topic, wav });
    try {
      const view = await sendRecording(topic.id, wav, source?.url ?? null, shown(topic));
      onActivity(true);
      setFlow({ step: "choose" });
      location.hash = `#recording/${view.recording.id}`;
    } catch (error) {
      setFlow({ step: "unsent", topic, wav, failure: failureOf(error) });
    }
  }

  const cancel = () => {
    release();
    setFlow({ step: "choose" });
  };

  const view = load.kind === "ready" ? load.value : null;
  const topic = view?.topics.find(({ id }) => id === chosen) ?? view?.topics[0] ?? null;
  const wantsPicture = topic?.picture === true && flow.step === "choose";

  // 絵のお題を選んでいる間は、次に見せる絵を読み、描いている途中なら、見えているときだけ様子を見に行く。
  useEffect(() => {
    if (!wantsPicture || !visible) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      try {
        const next = await fetchPicture();
        if (stopped) return;
        setPicture(next);
        if (next.picture?.status === "drawing") timer = setTimeout(() => void look(), POLL_MS);
      } catch (error) {
        if (!stopped) setNotice(`絵を読めなかった。${FAILURE_TEXT[failureOf(error)]}`);
      }
    };
    void look();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [wantsPicture, visible, picture?.picture?.id]);

  /** 前の絵をもう一度出しているなら、それを飛ばして新しい絵に。ほかは、今の絵を外して別の絵を描く。 */
  const skip = async () => {
    try {
      setPicture(picture?.review ? await skipReview() : await skipPicture());
    } catch (error) {
      setNotice(`別の絵にできなかった。${FAILURE_TEXT[failureOf(error)]}`);
    }
  };

  /** 録っている間に見せる絵。絵のお題で、描けた絵があるときだけ。 */
  const shown = (stageTopic: Topic) => (stageTopic.picture && picture?.picture?.status === "ready" ? picture.picture.id : null);

  return (
    <>
      <main class="screen" aria-busy={load.kind === "loading"}>
        {flow.step === "choose" && view && topic && (
          <Chooser
            view={view}
            topic={topic}
            source={source}
            picture={topic.picture ? picture : null}
            onClearSource={onClearSource}
            onChoose={setChosen}
            onSkip={() => void skip()}
            onStart={() => void start(topic)}
          />
        )}
        {flow.step === "choose" && load.kind === "failed" && (
          <div class="message">
            <p>{FAILURE_TEXT[load.failure]}</p>
            <button type="button" class="plain stock" onClick={() => location.reload()}>
              読み込み直す
            </button>
          </div>
        )}
        {flow.step === "opening" && (
          <Stage label="マイクを開いている" topic={flow.topic} picture={shown(flow.topic)}>
            <p class="stage-note">初めてなら、マイクを使ってよいか聞かれる。</p>
          </Stage>
        )}
        {flow.step === "prep" && (
          <>
            <Stage label="頭の中で準備する" topic={flow.topic}>
              <p class="big-clock" role="timer" aria-live="off">
                {clock(Math.max(0, flow.endsAt - now) + 999)}
              </p>
              <p class="stage-note">紙には書かない。0 になったら録音が始まり、録り直しはしない。</p>
            </Stage>
            <button type="button" class="plain stock stage-cancel" onClick={cancel}>
              やめる
            </button>
          </>
        )}
        {flow.step === "recording" && (
          <>
            <Stage label="録音している" live topic={flow.topic} picture={shown(flow.topic)}>
              <p class="big-clock" role="timer" aria-live="off">
                {clock(now - flow.startedAt)}
              </p>
              <p class="stage-note">
                {clock(MAX_RECORDING_MS)} で止まる。{flow.topic.measured ? "止めると、そのまま送る。" : "止めたあと、録り直せる。"}
              </p>
            </Stage>
            <button type="button" class="next stock" onClick={() => void stop(flow)}>
              {flow.topic.measured ? "止めて送る" : "止める"}
            </button>
          </>
        )}
        {(flow.step === "converting" || flow.step === "sending") && (
          <Stage label="送っている" topic={flow.topic}>
            <p class="stage-note">送ったら、文字にして数え、添削する。アプリを閉じても続く。</p>
            <Dots />
          </Stage>
        )}
        {flow.step === "review" && (
          <>
            <Stage label="録れた" topic={flow.topic} picture={shown(flow.topic)}>
              <p class="big-clock">{clock(wavMs(flow.wav))}</p>
              <p class="stage-note">送ると、文字にして数え、添削する。</p>
            </Stage>
            <div class="answers">
              <button type="button" class="answer stock" onClick={() => void start(flow.topic)}>
                録り直す
              </button>
              <button type="button" class="next stock" onClick={() => void send(flow.topic, flow.wav)}>
                送る
              </button>
            </div>
          </>
        )}
        {flow.step === "unsent" && (
          <>
            <Stage label="送れなかった" topic={flow.topic}>
              <p class="stage-note">{FAILURE_TEXT[flow.failure]}</p>
              <p class="stage-note">録った音は、この画面を開いている間だけ残る。</p>
            </Stage>
            <div class="answers">
              <button type="button" class="answer stock" onClick={cancel}>
                やめる
              </button>
              <button type="button" class="next stock" onClick={() => void send(flow.topic, flow.wav)}>
                もう一度送る
              </button>
            </div>
          </>
        )}
        {flow.step === "micFailed" && (
          <div class="message">
            <p>{MIC_TEXT[flow.problem]}</p>
            <button type="button" class="plain stock" onClick={cancel}>
              戻る
            </button>
          </div>
        )}
      </main>
      <Notice text={notice} />
    </>
  );
}

/** お題の下に出す一言。 */
const topicNote = (item: Topic) => (item.measured ? "測る録音" : item.picture ? "練習・毎回ちがう絵" : "練習");

function Chooser({
  view,
  topic,
  source,
  picture,
  onClearSource,
  onChoose,
  onSkip,
  onStart,
}: {
  view: RecordingsView;
  topic: Topic;
  source: Source | null;
  /** 絵のお題を選んでいるときの、次に見せる絵。読む前と、絵のお題でないときは null。 */
  picture: PictureView | null;
  onClearSource: () => void;
  onChoose: (id: string) => void;
  onSkip: () => void;
  onStart: () => void;
}) {
  const waiting = topic.picture && picture?.picture?.status !== "ready";
  return (
    <>
      <h1>録音</h1>
      <section class="topics">
        <h2 id="topic-heading">お題</h2>
        <ul class="items" role="radiogroup" aria-labelledby="topic-heading">
          {view.topics.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                class="item stock"
                role="radio"
                aria-checked={item.id === topic.id}
                data-chosen={String(item.id === topic.id)}
                onClick={() => onChoose(item.id)}
              >
                <span class="check round">{item.id === topic.id && <CheckIcon />}</span>
                <span class="item-text">
                  <span class="item-label">{item.title}</span>
                  <span class="item-note">{topicNote(item)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <p class="rule">
          {topic.measured
            ? `測る録音は、頭の中で ${PREP_SECONDS} 秒準備してから録り、録り直さない。毎回同じ条件で比べる。`
            : topic.picture
              ? "絵を見て、見えるものを英語で話す。手前から奥へ順に話すとよい。止めたあと録り直せる。"
              : "練習の録音は、止めたあと録り直せる。"}
        </p>
      </section>
      {topic.picture && <PicturePanel view={picture} onSkip={onSkip} />}
      {source && (
        <div class="attached">
          <a class="attached-link" href={source.url} target="_blank" rel="noopener noreferrer">
            <span class="field-label">録音に付ける教材</span>
            <span class="attached-url">{source.memo ?? shortUrl(source.url)}</span>
          </a>
          <button type="button" class="text-button" onClick={onClearSource}>
            外す
          </button>
        </div>
      )}
      <button type="button" class="next stock start" aria-disabled={waiting} onClick={() => !waiting && onStart()}>
        {topic.measured ? "準備を始める" : "録音を始める"}
      </button>
      {view.recent.length > 0 && (
        <section class="recent">
          <h2>最近の録音</h2>
          <ul>
            {view.recent.map((item) => (
              <li key={item.id}>
                <a href={`#recording/${item.id}`}>
                  <span class="recent-title">{item.topicTitle}</span>
                  <span class="recent-note">
                    {shortDate(item.day)}・{item.mode === "measured" ? "測る録音" : "練習"}・{recentState(item.stage, item.wordsPerMinute)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function recentState(stage: RecordingStage, wordsPerMinute: number | null): string {
  switch (stage) {
    case "transcribing":
      return "文字にしている";
    case "correcting":
      return `${wordsPerMinute} 語/分、添削している`;
    case "transcribeFailed":
      return "文字にできなかった";
    case "correctFailed":
      return `${wordsPerMinute} 語/分、添削できなかった`;
    case "done":
      return `${wordsPerMinute} 語/分`;
  }
}

function Stage({
  label,
  topic,
  live = false,
  picture = null,
  children,
}: {
  label: string;
  topic: Topic;
  live?: boolean;
  /** 絵のお題で録るときに見せる絵。 */
  picture?: PictureId | null;
  children: ComponentChildren;
}) {
  return (
    <section class="stage">
      <p class="stage-label">
        {live && <span class="live" aria-hidden="true" />}
        {label}
      </p>
      <h1 class="stage-topic">{topic.title}</h1>
      {picture !== null && <img class="picture stage-picture" src={pictureUrl(picture)} alt="説明する絵" />}
      {children}
    </section>
  );
}

/** 絵のお題で、次に見せる絵。描いている間と描けなかったときは、絵の代わりに一言を出す。 */
function PicturePanel({ view, onSkip }: { view: PictureView | null; onSkip: () => void }) {
  const picture = view?.picture ?? null;
  const review = view?.review ?? null;
  return (
    <div class="picture-panel">
      {review !== null && <p class="picture-again">{review.days} 日前の絵をもう一度</p>}
      {picture?.status === "ready" ? (
        <img class="picture" src={pictureUrl(picture.id)} alt={`説明する絵。${picture.scene}`} />
      ) : (
        <div class="picture picture-wait" role="status">
          {picture?.status === "failed" ? (
            <p>絵を描けなかった。{view?.job?.status === "failed" && JOB_ERROR_TEXT[view.job.error.reason]}</p>
          ) : (
            <>
              <p>絵を描いている。30 秒ほどかかる</p>
              <Dots />
            </>
          )}
        </div>
      )}
      {review !== null && (
        <p class="picture-note">
          {review.missed.length > 0 ? `前に言わなかったものが ${review.missed.length} つある。録ったあと、今回言えたかを見る。` : "前の録音と、数を比べる。"}
        </p>
      )}
      {picture !== null && picture.status !== "drawing" && (
        <button type="button" class="text-button picture-skip" onClick={onSkip}>
          {review !== null ? "新しい絵にする" : "別の絵にする"}
        </button>
      )}
    </div>
  );
}

const JOB_ERROR_TEXT: Readonly<Record<JobErrorReason, string>> = {
  misconfigured: "設定が足りなかった。Worker の vars・secret・AI バインディングを確かめる",
  unreachable: "つながらなかったか、時間内に答えがなかった",
  providerError: "エラーが返ってきた",
  refused: "LLM が添削を断った",
  badOutput: "答えの形が違った",
  duplicates: "前と同じ答えだった",
  noSpeech: "声が聞き取れなかった。マイクに近づいて、もう一度録る",
  timedOut: "途中で止まり、やり直しても終わらなかった",
};

/** 録音 1 回の数と添削。文字にしている間と添削している間は、見えているときだけ様子を見に行く。 */
function TakeView({ id }: { id: RecordingId }) {
  const [load, setLoad] = useState<Load<RecordingView>>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const visible = useVisible();

  const refresh = () =>
    fetchRecording(id).then(
      (value) => setLoad({ kind: "ready", value }),
      (error: unknown) => setLoad({ kind: "failed", failure: failureOf(error) }),
    );

  const stage = load.kind === "ready" ? stageOf(load.value.recording, load.value.job) : null;
  const working = stage === "transcribing" || stage === "correcting";

  useEffect(() => {
    if (visible) void refresh();
  }, [visible]);

  useEffect(() => {
    if (!working || !visible) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [working, visible]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const retry = async () => {
    if (busy) return;
    setBusy(true);
    try {
      setLoad({ kind: "ready", value: await retryRecording(id) });
    } catch (error) {
      setNotice(FAILURE_TEXT[failureOf(error)]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <main class="screen" aria-busy={load.kind === "loading"}>
        <header class="card-bar">
          <a class="back" href="#recording">
            戻る
          </a>
        </header>
        <h1 class="visually-hidden">録音</h1>
        {load.kind === "ready" && stage && <Take view={load.value} stage={stage} busy={busy} onRetry={() => void retry()} />}
        {load.kind === "failed" && (
          <div class="message">
            <p>{FAILURE_TEXT[load.failure]}</p>
          </div>
        )}
      </main>
      <Notice text={notice} />
    </>
  );
}

function Take({ view, stage, busy, onRetry }: { view: RecordingView; stage: RecordingStage; busy: boolean; onRetry: () => void }) {
  const { recording, ordinal, previous, job } = view;
  const { speech, feedback } = recording;
  const error = job?.status === "failed" ? job.error : null;
  const mistakes = feedback?.mistakes.length ?? null;
  return (
    <>
      <article class="take">
        <div class="take-head">
          <p class="take-meta">
            <span>{ordinal === null ? "練習の録音" : `測る録音 ${ordinal} 回目`}</span>
            <span>{shortDate(recording.day)}</span>
          </p>
          <p class="take-topic">{recording.topicTitle}</p>
          <p class="take-length">{clock(recording.durationMs)}</p>
        </div>
        {speech ? (
          <dl class="tiles graph">
            <Tile label="語 / 分" value={speech.numbers.wordsPerMinute} before={previous?.numbers.wordsPerMinute ?? null} better="more" />
            <Tile label="2 秒以上の沈黙" value={speech.numbers.silences} before={previous?.numbers.silences ?? null} better="fewer" />
            <Tile label="文法の間違い" value={mistakes} before={previous?.mistakes ?? null} better="fewer" />
          </dl>
        ) : (
          <div class="take-wait">
            {stage === "transcribing" ? (
              <>
                <p>文字にして、数えている</p>
                <Dots />
              </>
            ) : (
              <p>文字にできなかった。{error && JOB_ERROR_TEXT[error.reason]}</p>
            )}
          </div>
        )}
        {recording.mode === "measured" && <p class="take-note">準備は頭の中で {PREP_SECONDS} 秒、録り直しなし</p>}
        {view.repeatOf !== null && <p class="take-note">同じ絵の 2 回目。{view.repeatOf.days} 日前の録音と比べる</p>}
      </article>
      {recording.pictureId !== null && <img class="picture take-picture" src={pictureUrl(recording.pictureId)} alt="説明した絵" />}
      {recording.sourceUrl && (
        <div class="attached">
          <a class="attached-link" href={recording.sourceUrl} target="_blank" rel="noopener noreferrer">
            <span class="field-label">教材</span>
            <span class="attached-url">{shortUrl(recording.sourceUrl)}</span>
          </a>
        </div>
      )}

      {speech && (
        <section class="review">
          <h2>添削</h2>
          {stage === "correcting" && (
            <div class="review-wait">
              <p>{job?.provider === "qwen" ? "添削している。数分かかることがある。" : "添削している。1 分ほどかかることがある。"}</p>
              <Dots />
            </div>
          )}
          {stage === "correctFailed" && <p class="review-wait">添削できなかった。{error && JOB_ERROR_TEXT[error.reason]}</p>}
          {feedback && (
            <>
              <div class="review-block">
                <h3>自然な言い直し</h3>
                <p class="rewrite-key">
                  <del>取り消し線</del>は話した言い方、<ins>印</ins>は直した言い方
                </p>
                <p lang="en" class="rewrite">
                  {diffRewrite(speech.transcript, feedback.rewrite).map(({ kind, text }, i) =>
                    kind === "said" ? <del key={i}>{text}</del> : kind === "better" ? <ins key={i}>{text}</ins> : text,
                  )}
                </p>
              </div>
              <div class="review-block">
                <h3>間違いと理由</h3>
                {feedback.mistakes.length === 0 ? (
                  <p class="done-line">
                    <CheckIcon />
                    文法の間違いはなかった
                  </p>
                ) : (
                  <ol class="mistakes">
                    {feedback.mistakes.map(({ said, better, why, category }, i) => (
                      <li key={i}>
                        <p lang="en">
                          <del>{said}</del>
                          <span class="visually-hidden">を</span>
                          <ins>{better}</ins>
                          <span class="visually-hidden">に直す</span>
                        </p>
                        <p class="why-note">
                          {category !== null && <span class="kind">{categoryName(category)}</span>}
                          {why}
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
                {view.cards > 0 && <p class="cards-made">{view.cards} つの言い方をカードにした。カードの画面で、新しいカードの先に出る</p>}
              </div>
              {feedback.recalled !== undefined && feedback.recalled.length > 0 && (
                <div class="review-block">
                  <h3>前に言わなかったもの</h3>
                  <ul class="phrases recalled">
                    {feedback.recalled.map(({ en, ja, mentioned }, i) => (
                      <li key={i} data-mentioned={String(mentioned)}>
                        <p lang="en">{en}</p>
                        <p class="why-note">
                          {ja}・{mentioned ? "今回は言えた" : "まだ言っていない"}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {feedback.missed !== undefined && feedback.missed.length > 0 && (
                <div class="review-block">
                  <h3>{feedback.recalled !== undefined ? "今回、絵にあって言わなかったもの" : "絵にあって、言わなかったもの"}</h3>
                  <ul class="phrases">
                    {feedback.missed.map(({ en, ja }, i) => (
                      <li key={i}>
                        <p lang="en">{en}</p>
                        <p class="why-note">{ja}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {feedback.phrases.length > 0 && (
                <div class="review-block">
                  <h3>次に使える表現</h3>
                  <ul class="phrases">
                    {feedback.phrases.map(({ en, ja }, i) => (
                      <li key={i}>
                        <p lang="en">{en}</p>
                        <p class="why-note">{ja}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
          <details class="transcript">
            <summary>文字にしたもの</summary>
            <p lang="en">{speech.transcript}</p>
          </details>
        </section>
      )}

      {(stage === "transcribeFailed" || stage === "correctFailed") && error?.reason !== "noSpeech" && (
        <button type="button" class="next stock" aria-disabled={busy} onClick={onRetry}>
          {stage === "transcribeFailed" ? "もう一度文字にする" : "もう一度添削する"}
        </button>
      )}
    </>
  );
}

function Tile({ label, value, before, better }: { label: string; value: number | null; before: number | null; better: Better }) {
  return (
    <div class="tile">
      <dt>{label}</dt>
      <dd>
        <b>{value ?? "…"}</b>
        {before !== null && (
          <span class="was" data-better={String(value !== null && improved(value, before, better))}>
            前回 {before}
          </span>
        )}
      </dd>
    </div>
  );
}

function Dots() {
  return (
    <span class="writing" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}

function Notice({ text }: { text: string | null }) {
  return (
    <div role="status">
      {text && (
        <div class="toast" key={text}>
          <span>{text}</span>
        </div>
      )}
    </div>
  );
}
