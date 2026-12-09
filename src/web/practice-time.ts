// 練習の画面（カード、録音）で練習した時間を数えて、結び付いた練習に記録する。
import { useEffect, useRef, useState } from "preact/hooks";
import { IDLE_LIMIT_MS, sessionMinutes } from "../domain/cards.ts";
import type { Source } from "../domain/sources.ts";
import { type Failure, failureOf, logMinutes } from "./api.ts";

/** 画面が見えているか。ホーム画面のアプリを閉じたり、ほかのアプリに移ったりすると false。 */
export function useVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const follow = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", follow);
    return () => document.removeEventListener("visibilitychange", follow);
  }, []);
  return visible;
}

/**
 * `active` の間を、練習した時間として数える。操作のない間は IDLE_LIMIT_MS までしか数えない。
 * `active` でなくなったとき（今日のカードが終わった、画面を離れた、アプリを閉じた）に、結び付いた練習へ分を記録する。
 * `source` があれば、記録するときの教材を記録に付ける。
 */
export function useMinutesLog(
  itemId: string | null,
  active: boolean,
  onLogged: (minutes: number, failure: Failure | null) => void,
  source: Source | null = null,
): { touch(reviewed?: boolean): void } {
  const segment = useRef<{ activeMs: number; last: number; reviewed: number } | null>(null);
  const notify = useRef(onLogged);
  notify.current = onLogged;
  const attached = useRef(source);
  attached.current = source;

  useEffect(() => {
    if (!active || itemId === null) return;
    segment.current = { activeMs: 0, last: performance.now(), reviewed: 0 };
    return () => {
      const current = segment.current;
      segment.current = null;
      if (!current) return;
      const minutes = sessionMinutes(current.activeMs + Math.min(performance.now() - current.last, IDLE_LIMIT_MS), current.reviewed);
      if (minutes === 0) return;
      logMinutes(itemId, minutes, attached.current).then(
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
