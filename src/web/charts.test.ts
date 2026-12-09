import { describe, expect, test } from "vitest";
import { lineDots, minuteBars } from "./charts.ts";

const BOX = { width: 300, height: 140, top: 20, bottom: 20, side: 30 };

describe("lineDots", () => {
  test("回を左右の余白の間に等しく並べ、いちばん高い値を上の端、低い値を下の端に置く", () => {
    expect(lineDots([71, 92, 84], BOX)).toEqual([
      { x: 30, y: 120, value: 71 },
      { x: 150, y: 20, value: 92 },
      { x: 270, y: (140 - 20 - 20) * (8 / 21) + 20, value: 84 },
    ]);
  });

  test("1 回だけなら真ん中に、どれも同じ値なら縦の真ん中に置く", () => {
    expect(lineDots([80], BOX)).toEqual([{ x: 150, y: 70, value: 80 }]);
    expect(lineDots([80, 80], BOX).map(({ y }) => y)).toEqual([70, 70]);
  });
});

describe("minuteBars", () => {
  test("2px の間を空けて並べ、目標に届いた日を met にする。縦は目標の 1.5 倍まで", () => {
    const { bars, goalY, baseY } = minuteBars([0, 10, 20, 30], 20, 38, 90);
    expect(bars.map(({ x, width }) => [x, width])).toEqual([
      [0, 8],
      [10, 8],
      [20, 8],
      [30, 8],
    ]);
    expect(bars.map(({ met }) => met)).toEqual([false, false, true, true]);
    expect(bars.map(({ height }) => height)).toEqual([0, 30, 60, 90]);
    expect(goalY).toBe(30);
    expect(baseY).toBe(90);
  });

  test("目標より多い日があれば、その日に合わせる。目標が 0 なら、どの日も届いたことにしない", () => {
    expect(minuteBars([60, 15], 20, 10, 90).bars.map(({ height }) => height)).toEqual([90, 22.5]);
    expect(minuteBars([5], 0, 10, 90).bars[0]?.met).toBe(false);
  });
});
