import { useEffect, useState } from "preact/hooks";
import type { AgainHistory } from "../domain/again-reasons.ts";
import { categoryName, type MistakeTable } from "../domain/mistakes.ts";
import type { HistoryView, MeasuredPoint, TopicHistory } from "../domain/recordings.ts";
import type { SourceEntry, SourcesView } from "../domain/sources.ts";
import { CallNotes } from "./CallNotes.tsx";
import { FAILURE_TEXT, type Failure, failureOf, fetchHistory, fetchSources } from "./api.ts";
import { type Dot, minuteBars, seriesDots } from "./charts.ts";
import { shortUrl } from "./format.ts";
import { useVisible } from "./practice-time.ts";
import { shortDate } from "./recording-screen.ts";

type Load =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly view: HistoryView; readonly sources: SourcesView }
  | { readonly kind: "failed"; readonly failure: Failure };

/**
 * 記録の画面。測るお題ごとの回ごとの数と、間違いの種類ごとの数と、カードで言えなかった言い回しと、直近 28 日の分数と、
 * 記録に付けた教材。いちばん上に、英会話の通話のまとめを貼る欄。
 */
export function History() {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [chosen, setChosen] = useState<string | null>(null);
  const [logged, setLogged] = useState(0);
  const visible = useVisible();

  useEffect(() => {
    if (!visible) return;
    Promise.all([fetchHistory(), fetchSources()]).then(
      ([view, sources]) => setLoad({ kind: "ready", view, sources }),
      (error: unknown) => setLoad({ kind: "failed", failure: failureOf(error) }),
    );
  }, [visible, logged]);

  const view = load.kind === "ready" ? load.view : null;

  return (
    <main class="screen" aria-busy={load.kind === "loading"}>
      <h1>記録</h1>
      <CallNotes onLogged={() => setLogged((n) => n + 1)} />
      {view && (
        <>
          {view.topics.length > 0 ? (
            <Measured topics={view.topics} chosen={chosen} onChoose={setChosen} />
          ) : (
            <div class="message">
              <p>測るお題がない。設定で、測る録音のお題を足す。</p>
              <a class="plain stock link-button" href="#today/settings">
                設定を開く
              </a>
            </div>
          )}
          {hasMistakeTable(view.mistakes) && <Mistakes table={view.mistakes} />}
          {(view.again.missed.length > 0 || view.again.slow > 0) && <Missed again={view.again} />}
          <Minutes view={view} />
          {load.kind === "ready" && load.sources.entries.length > 0 && <Sources entries={load.sources.entries} />}
        </>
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
  );
}

const LINE = { width: 318, height: 160, top: 28, bottom: 30, side: 30 };
/** 線に色を分けるお題の数。これより後のお題の線は、--muted で描く。 */
const SERIES_COLORS = 4;

/**
 * 測るお題の 1 分あたりの語数を、お題ごとの線にして 1 つのグラフに重ねる。色は、測ったお題の並びで決める。
 * 札（凡例）を押すと、そのお題の線だけを色で残してほかを灰にし、値と日付と回ごとの表を出す。もう一度押すと全部に戻る。
 * 測ったお題が 1 つだけなら、初めからそのお題を選んでおく。
 */
function Measured({ topics, chosen, onChoose }: { topics: readonly TopicHistory[]; chosen: string | null; onChoose: (topicId: string | null) => void }) {
  const series = topics
    .filter(({ points }) => points.length > 0)
    .map((topic, i) => ({ topic, color: i < SERIES_COLORS ? String(i + 1) : "other" }));
  const waiting = topics.filter(({ points }) => points.length === 0).map(({ title }) => title);
  const focused = series.length === 1 ? series[0] : series.find(({ topic }) => topic.topicId === chosen);
  const dots = seriesDots(
    series.map(({ topic }) => topic.points.map(({ day, numbers }) => ({ day, value: numbers.wordsPerMinute }))),
    LINE,
  );
  const count = series.reduce((sum, { topic }) => sum + topic.points.length, 0);
  const baseline = LINE.height - LINE.bottom + 6;
  const days = series.flatMap(({ topic }) => topic.points.map(({ day }) => day)).sort();
  const firstDay = days[0];
  const lastDay = days[days.length - 1];
  // 選んだ線を最後に描き、ほかの線の上に出す。
  const order = series.map((_, i) => i).sort((a, b) => Number(series[a] === focused) - Number(series[b] === focused));
  return (
    <section class="chart-card measured">
      <header>
        <h2>1 分あたりの語数</h2>
        <span>測る録音 {count} 回</span>
      </header>
      {series.length === 0 ? (
        <p class="chart-empty">まだ測っていない。録音の画面で、測るお題を録る。</p>
      ) : (
        <>
          <div class="chips legend" role="group" aria-label="お題">
            {series.map(({ topic, color }) => (
              <button
                type="button"
                key={topic.topicId}
                class="chip"
                data-series={color}
                aria-pressed={topic === focused?.topic}
                disabled={series.length === 1}
                onClick={() => onChoose(topic === focused?.topic ? null : topic.topicId)}
              >
                <span class="swatch" aria-hidden="true" />
                <span class="legend-title">{topic.title}</span>
              </button>
            ))}
          </div>
          <div class="graph chart" data-focused={String(focused !== undefined)}>
            <svg viewBox={`0 0 ${LINE.width} ${LINE.height}`} role="img" aria-label={chartLabel(series.map(({ topic }) => topic))}>
              <line class="axis" x1="0" y1={baseline} x2={LINE.width} y2={baseline} />
              {focused === undefined && firstDay && lastDay && (
                <>
                  <text class="date" x={LINE.side} y={LINE.height - 8} text-anchor="middle">
                    {shortDate(firstDay)}
                  </text>
                  {lastDay !== firstDay && (
                    <text class="date" x={LINE.width - LINE.side} y={LINE.height - 8} text-anchor="middle">
                      {shortDate(lastDay)}
                    </text>
                  )}
                </>
              )}
              {order.map((index) => {
                const entry = series[index];
                const line = dots[index] ?? [];
                if (!entry) return null;
                const muted = focused !== undefined && entry !== focused;
                return (
                  <g key={entry.topic.topicId} class="series" data-series={muted ? "muted" : entry.color}>
                    {line.length > 1 && <polyline class="line" points={line.map(({ x, y }) => `${x},${y}`).join(" ")} />}
                    {line.map((dot, i) => (
                      <circle key={entry.topic.points[i]?.recordingId} class="dot" cx={dot.x} cy={dot.y} r="5" />
                    ))}
                    {entry === focused && <Labels points={entry.topic.points} dots={line} />}
                  </g>
                );
              })}
            </svg>
          </div>
          {focused ? (
            <Numbers points={focused.topic.points} />
          ) : (
            <p class="chart-empty">お題の札を押すと、そのお題の値と回ごとの数を出す。</p>
          )}
        </>
      )}
      {series.length > 0 && waiting.length > 0 && <p class="chart-empty">まだ測っていないお題: {waiting.join("、")}</p>}
    </section>
  );
}

function chartLabel(topics: readonly TopicHistory[]): string {
  return topics.map(({ title, points }) => `${title}は${points.map(({ numbers }) => numbers.wordsPerMinute).join("、")}`).join("。");
}

/** 選んだ線の値と日付。点が多いときは、最初と最後と、いちばん高い点だけに書く。 */
function Labels({ points, dots }: { points: readonly MeasuredPoint[]; dots: readonly Dot[] }) {
  const highest = Math.max(...dots.map(({ value }) => value));
  const labeled = (i: number) => points.length <= 6 || i === 0 || i === points.length - 1 || dots[i]?.value === highest;
  return (
    <>
      {dots.map((dot, i) =>
        labeled(i) ? (
          <g key={points[i]?.recordingId}>
            <text class="value" x={dot.x} y={dot.y - 12} text-anchor="middle">
              {dot.value}
            </text>
            <text class="date" x={dot.x} y={LINE.height - 8} text-anchor="middle">
              {points[i] && shortDate(points[i].day)}
            </text>
          </g>
        ) : null,
      )}
    </>
  );
}

function Numbers({ points }: { points: readonly MeasuredPoint[] }) {
  return (
    <table class="numbers">
      <thead>
        <tr>
          <th scope="col">回</th>
          <th scope="col">語/分</th>
          <th scope="col">沈黙</th>
          <th scope="col">間違い</th>
        </tr>
      </thead>
      <tbody>
        {points.map(({ recordingId, numbers, mistakes }, i) => (
          <tr key={recordingId} data-latest={String(i === points.length - 1)}>
            <th scope="row">
              <a href={`#recording/${recordingId}`}>{i + 1} 回目</a>
            </th>
            <td>{numbers.wordsPerMinute}</td>
            <td>{numbers.silences}</td>
            <td>{mistakes ?? <span aria-label="添削していない">-</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 添削した録音か、確かめたカードの録音か、自分で文法の間違いとしたもう一度があれば、間違いの表を出す。 */
const hasMistakeTable = ({ recordings, checks, own }: MistakeTable) =>
  recordings.recent + recordings.before + checks.recent + checks.before + own > 0;

/**
 * 録音の添削とカードの確かめの間違いを、種類ごとに数えた表。直近 4 週の多い順に、その前の 4 週と並べる。
 * カードのもう一度に自分で文法の間違いとしたものがあれば、確かめと同じ答えを数えることがあるので、足さずに「自分で」の列に分ける。
 */
function Mistakes({ table: { recordings, checks, own, rows } }: { table: MistakeTable }) {
  const owned = own > 0;
  return (
    <section class="chart-card kinds">
      <header>
        <h2>文法の間違い</h2>
        <span>添削と確かめから、種類ごとに</span>
      </header>
      {rows.length === 0 && <p class="chart-empty">直近 8 週の添削と確かめに、文法の間違いはなかった。</p>}
      <table class="numbers">
        <thead>
          <tr>
            <th scope="col">種類</th>
            <th scope="col">直近 4 週</th>
            <th scope="col">その前 4 週</th>
            {owned && <th scope="col">自分で</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.category ?? "none"}>
              <th scope="row">{row.category === null ? "分類する前" : categoryName(row.category)}</th>
              <td>{row.recent}</td>
              <td>{row.before}</td>
              {owned && <td>{row.own}</td>}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">添削した録音</th>
            <td>{recordings.recent}</td>
            <td>{recordings.before}</td>
            {owned && <td />}
          </tr>
          <tr>
            <th scope="row">カードの確かめ</th>
            <td>{checks.recent}</td>
            <td>{checks.before}</td>
            {owned && <td />}
          </tr>
          {owned && (
            <tr>
              <th scope="row" colSpan={4}>
                「自分で」は、直近 4 週にもう一度で選んだ数
              </th>
            </tr>
          )}
        </tfoot>
      </table>
    </section>
  );
}

/** カードのもう一度で選んだ、言えなかった言い回しを多い順に並べ、詰まったにした数を添える。どちらも直近 4 週。 */
function Missed({ again: { missed, slow } }: { again: AgainHistory }) {
  return (
    <section class="chart-card kinds missed">
      <header>
        <h2>言えなかった言い回し</h2>
        <span>カードから</span>
      </header>
      {missed.length === 0 && <p class="chart-empty">直近 4 週に、言えなかった言い回しはない。</p>}
      <table class="numbers">
        <thead>
          <tr>
            <th scope="col">言い回し</th>
            <th scope="col">直近 4 週</th>
          </tr>
        </thead>
        <tbody>
          {missed.map(({ phrase, count }) => (
            <tr key={phrase}>
              <th scope="row" lang="en">
                {phrase}
              </th>
              <td>{count}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">詰まった</th>
            <td>{slow}</td>
          </tr>
        </tfoot>
      </table>
    </section>
  );
}

const BARS = { width: 342, height: 90 };

function Minutes({ view }: { view: HistoryView }) {
  const { days, goal } = view;
  const { bars, goalY, baseY } = minuteBars(
    days.map(({ minutes }) => minutes),
    goal,
    BARS.width,
    BARS.height,
  );
  const practiced = days.filter(({ minutes }) => minutes > 0).length;
  const met = bars.filter(({ met }) => met).length;
  return (
    <section class="days">
      <header>
        <h2>毎日の分数</h2>
        <span>直近 4 週、線は目標の {goal} 分</span>
      </header>
      <svg
        viewBox={`0 0 ${BARS.width} ${BARS.height + 1}`}
        role="img"
        aria-label={`直近 ${days.length} 日のうち ${practiced} 日練習し、${met} 日で目標の ${goal} 分に届いた`}
      >
        {bars.map((bar, i) =>
          bar.height > 0 ? (
            <rect key={days[i]?.day} class="bar" data-met={String(bar.met)} x={bar.x} y={bar.y} width={bar.width} height={bar.height} rx="3">
              <title>
                {days[i] && shortDate(days[i].day)} {days[i]?.minutes} 分
              </title>
            </rect>
          ) : null,
        )}
        {goal > 0 && <line class="goal" x1="0" y1={goalY} x2={BARS.width} y2={goalY} />}
        <line class="axis" x1="0" y1={baseY + 0.5} x2={BARS.width} y2={baseY + 0.5} />
      </svg>
      <p class="days-range">
        <span>{days[0] && shortDate(days[0].day)}</span>
        <span>今日（途中）</span>
      </p>
    </section>
  );
}

/** 記録に付けた教材。新しい順に、メモ（なければ URL）・日付・練習の名前を並べ、押すと新しいタブで開く。 */
function Sources({ entries }: { entries: readonly SourceEntry[] }) {
  return (
    <section class="recent sources">
      <header>
        <h2>教材</h2>
        <span>記録に付けた URL、新しい順</span>
      </header>
      <ul>
        {entries.map(({ entryId, url, memo, day, itemLabel }) => (
          <li key={entryId}>
            <a href={url} target="_blank" rel="noopener noreferrer">
              <span class="recent-title source-title">{memo ?? shortUrl(url)}</span>
              {memo !== null && <span class="source-url">{shortUrl(url)}</span>}
              <span class="recent-note">
                {shortDate(day)}・{itemLabel ?? "メニューから消した練習"}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
