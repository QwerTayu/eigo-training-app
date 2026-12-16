// 記録の画面の、折れ線と棒の置き場所。描くのは History.tsx で、ここは数を座標に直すだけ。

import { type Day, daysBetween } from "../domain/day.ts";

export interface Box {
  readonly width: number;
  readonly height: number;
  /** 上下左右の余白。値と日付の文字を置く。 */
  readonly top: number;
  readonly bottom: number;
  readonly side: number;
}

export interface Dot {
  readonly x: number;
  readonly y: number;
  readonly value: number;
}

export interface DayValue {
  readonly day: Day;
  readonly value: number;
}

/**
 * いくつかの線の点を、同じ目盛りで置く。横は日付で、いちばん古い日を左の余白、いちばん新しい日を右の余白に置き、
 * どの点も同じ日なら真ん中に置く。縦は全部の線の値の幅に合わせ、どれも同じ値なら真ん中に置く。
 * 縦の目盛りを 0 から始めないのは、回ごとの小さな伸びを見せるため。
 */
export function seriesDots(series: readonly (readonly DayValue[])[], { width, height, top, bottom, side }: Box): Dot[][] {
  const all = series.flat();
  if (all.length === 0) return series.map(() => []);
  const values = all.map(({ value }) => value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const first = all.reduce((a, b) => (b.day < a.day ? b : a)).day;
  const span = Math.max(...all.map(({ day }) => daysBetween(first, day)));
  const inner = height - top - bottom;
  return series.map((points) =>
    points.map(({ day, value }) => ({
      x: span > 0 ? side + (daysBetween(first, day) / span) * (width - side * 2) : width / 2,
      y: high === low ? top + inner / 2 : top + ((high - value) / (high - low)) * inner,
      value,
    })),
  );
}

export interface Bar {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly met: boolean;
}

export interface Bars {
  readonly bars: readonly Bar[];
  /** 目標の線の高さ。 */
  readonly goalY: number;
  /** 棒の下の端。 */
  readonly baseY: number;
}

/** 日ごとの分数を、2px の間を空けた棒にする。縦は目標の 1.5 倍か、いちばん多い日の大きい方まで。 */
export function minuteBars(minutes: readonly number[], goal: number, width: number, height: number, gap = 2): Bars {
  const top = Math.max(goal * 1.5, ...minutes, 1);
  const barWidth = (width - gap * (minutes.length - 1)) / minutes.length;
  const scale = (value: number) => (value / top) * height;
  return {
    bars: minutes.map((value, i) => ({
      x: i * (barWidth + gap),
      y: height - scale(value),
      width: barWidth,
      height: scale(value),
      met: goal > 0 && value >= goal,
    })),
    goalY: height - scale(goal),
    baseY: height,
  };
}
