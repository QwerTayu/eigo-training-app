// 記録の画面の、折れ線と棒の置き場所。描くのは History.tsx で、ここは数を座標に直すだけ。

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

/**
 * 回ごとの値を、左から等しい間隔で並べる。縦は値の幅に合わせ、1 点だけ・どれも同じ値なら真ん中に置く。
 * 縦の目盛りを 0 から始めないのは、回ごとの小さな伸びを見せるため。値はそれぞれの点に書く。
 */
export function lineDots(values: readonly number[], { width, height, top, bottom, side }: Box): Dot[] {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const inner = height - top - bottom;
  const step = values.length > 1 ? (width - side * 2) / (values.length - 1) : 0;
  return values.map((value, i) => ({
    x: values.length > 1 ? side + i * step : width / 2,
    y: high === low ? top + inner / 2 : top + ((high - value) / (high - low)) * inner,
    value,
  }));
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
