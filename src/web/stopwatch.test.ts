import { describe, expect, test } from "vitest";
import { MAX_AMOUNT } from "../domain/menu.ts";
import {
  clockText,
  elapsedOf,
  loadWatch,
  minutesOf,
  saveWatch,
  startWatch,
  stopWatch,
  type WatchStorage,
} from "./stopwatch.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** localStorage の代わり。 */
function memory(): { storage: WatchStorage; items: Map<string, string> } {
  const items = new Map<string, string>();
  const store = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
  return { storage: () => store, items };
}

describe("ストップウォッチの数え方", () => {
  test("始めた時刻からの差で数え、止めると止めたところで止まり、続けるとそこから数える", () => {
    const running = startWatch(null, 1_000_000);
    expect(elapsedOf(running, 1_000_000 + 90 * SECOND)).toBe(90 * SECOND);

    const stopped = stopWatch(running, 1_000_000 + 90 * SECOND);
    expect(stopped).toEqual({ elapsedMs: 90 * SECOND, startedAt: null });
    expect(elapsedOf(stopped, 9_000_000)).toBe(90 * SECOND);

    const resumed = startWatch(stopped, 5_000_000);
    expect(elapsedOf(resumed, 5_000_000 + 30 * SECOND)).toBe(2 * MINUTE);
  });

  test("端末の時計が戻っても、負に数えない", () => {
    expect(elapsedOf({ elapsedMs: 5 * SECOND, startedAt: 1_000_000 }, 900_000)).toBe(5 * SECOND);
  });
});

describe("minutesOf", () => {
  test("いちばん近い分にする。7:42 は 8、7:20 は 7、7:30 は 8", () => {
    expect(minutesOf(7 * MINUTE + 42 * SECOND)).toBe(8);
    expect(minutesOf(7 * MINUTE + 20 * SECOND)).toBe(7);
    expect(minutesOf(7 * MINUTE + 30 * SECOND)).toBe(8);
  });

  test("1 分より少なくも、記録 1 件の上限より多くもしない", () => {
    expect(minutesOf(0)).toBe(1);
    expect(minutesOf(20 * SECOND)).toBe(1);
    expect(minutesOf(24 * 60 * MINUTE)).toBe(MAX_AMOUNT);
  });
});

describe("clockText", () => {
  test("分と秒を 2 桁ずつ書き、1 時間を超えても分で数える", () => {
    expect(clockText(0)).toBe("00:00");
    expect(clockText(7 * MINUTE + 42 * SECOND + 999)).toBe("07:42");
    expect(clockText(75 * MINUTE + 3 * SECOND)).toBe("75:03");
  });
});

describe("覚えたストップウォッチ", () => {
  test("練習ごとに覚えて、読み直せる。消すと押していないものに戻る", () => {
    const { storage } = memory();
    const running = startWatch(null, 1_000_000);
    saveWatch(storage, "shadowing", running);
    saveWatch(storage, "ja-to-en", { elapsedMs: 3 * MINUTE, startedAt: null });

    expect(loadWatch(storage, "shadowing")).toEqual(running);
    expect(loadWatch(storage, "ja-to-en")).toEqual({ elapsedMs: 3 * MINUTE, startedAt: null });
    expect(loadWatch(storage, "talk")).toBeNull();

    saveWatch(storage, "shadowing", null);
    expect(loadWatch(storage, "shadowing")).toBeNull();
    expect(loadWatch(storage, "ja-to-en")).not.toBeNull();
  });

  test("形の違うものは、押していないものとして読む", () => {
    const { storage, items } = memory();
    for (const wrong of ["not json", "[]", "1", '{"elapsedMs":-1,"startedAt":null}', '{"elapsedMs":0,"startedAt":"now"}', "{}"]) {
      items.set("stopwatch.shadowing", wrong);
      expect(loadWatch(storage, "shadowing"), wrong).toBeNull();
    }
  });

  test("読めも書けもしないブラウザでは、投げずに、押していないものとして読む", () => {
    const blocked: WatchStorage = () => {
      throw new Error("SecurityError");
    };
    expect(loadWatch(blocked, "shadowing")).toBeNull();
    expect(() => saveWatch(blocked, "shadowing", startWatch(null, 0))).not.toThrow();
  });
});
