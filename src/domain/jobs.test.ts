import { describe, expect, test } from "vitest";
import {
  advance,
  IllegalTransition,
  isStale,
  type Job,
  type JobEvent,
  type JobId,
  type JobOf,
  MAX_ATTEMPTS,
  nextWake,
  RUNNING_TIMEOUT_MS,
} from "./jobs.ts";

type CardJob = JobOf<"generateCards">;

const T0 = Date.parse("2026-12-09T10:00:00Z");
const queued: CardJob = {
  id: 1 as JobId,
  kind: "generateCards",
  provider: "claude",
  input: { scenes: ["店で頼む"], count: 10, level: "easy", grammar: ["present"], levelChange: null, fromMistakes: false },
  attempts: 0,
  createdAt: T0,
  status: "queued",
  startedAt: null,
  finishedAt: null,
  result: null,
  error: null,
};

const start = (job: CardJob, at = T0 + 1): CardJob => advance(job, { type: "start", at });
const succeed: JobEvent<"generateCards"> = { type: "succeed", at: T0 + 2, result: { added: 9, skipped: 1 } };
const fail: JobEvent<"generateCards"> = { type: "fail", at: T0 + 2, error: { reason: "badOutput", detail: "Not JSON" } };
const timeOut: JobEvent<"generateCards"> = { type: "timeOut", at: T0 + RUNNING_TIMEOUT_MS + 1 };

describe("advance", () => {
  test("並んだ仕事を動かすと、始めた時刻と回数が付く", () => {
    expect(start(queued)).toMatchObject({ status: "running", startedAt: T0 + 1, attempts: 1, result: null, error: null });
  });

  test("動いている仕事は、結果を持って終わるか、わけを持って失敗する", () => {
    expect(advance(start(queued), succeed)).toMatchObject({
      status: "done",
      startedAt: T0 + 1,
      finishedAt: T0 + 2,
      result: { added: 9, skipped: 1 },
      error: null,
    });
    expect(advance(start(queued), fail)).toMatchObject({
      status: "failed",
      finishedAt: T0 + 2,
      result: null,
      error: { reason: "badOutput" },
    });
  });

  test("止まった仕事は、回数が残っていれば並べ直し、残っていなければ timedOut で失敗にする", () => {
    expect(advance(start(queued), timeOut)).toMatchObject({ status: "queued", startedAt: null, attempts: 1 });

    let job: CardJob = queued;
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      job = advance(start(job), timeOut);
      expect(job.status).toBe("queued");
    }
    expect(advance(start(job), timeOut)).toMatchObject({
      status: "failed",
      attempts: MAX_ATTEMPTS,
      error: { reason: "timedOut" },
    });
  });

  test("決まった道のほかは IllegalTransition。終わった仕事は、もう動かない", () => {
    const done = advance(start(queued), succeed);
    const failed = advance(start(queued), fail);
    const illegal: [CardJob, JobEvent<"generateCards">][] = [
      [queued, succeed],
      [queued, fail],
      [queued, timeOut],
      [start(queued), { type: "start", at: T0 }],
      [done, { type: "start", at: T0 }],
      [done, fail],
      [done, timeOut],
      [failed, succeed],
      [failed, { type: "start", at: T0 }],
    ];
    for (const [job, event] of illegal) expect(() => advance(job, event), `${job.status} + ${event.type}`).toThrow(IllegalTransition);
  });
});

describe("isStale", () => {
  test("動かし始めてから RUNNING_TIMEOUT_MS が過ぎた仕事だけ", () => {
    const running = start(queued, T0);
    expect(isStale(running, T0 + RUNNING_TIMEOUT_MS - 1)).toBe(false);
    expect(isStale(running, T0 + RUNNING_TIMEOUT_MS)).toBe(true);
    expect(isStale(queued, T0 + 10 * RUNNING_TIMEOUT_MS)).toBe(false);
  });
});

describe("nextWake", () => {
  const now = T0 + 60_000;
  test("並んだ仕事があれば今、動いている仕事だけなら止まったと見る時刻、どちらもなければ起きない", () => {
    const running = start({ ...queued, id: 2 as JobId }, T0);
    const done: Job = advance(start({ ...queued, id: 3 as JobId }), succeed);
    expect(nextWake([running, queued], now)).toBe(now);
    expect(nextWake([running, done], now)).toBe(T0 + RUNNING_TIMEOUT_MS);
    expect(nextWake([done], now)).toBeNull();
    expect(nextWake([], now)).toBeNull();
  });

  test("もう止まったと見る時刻を過ぎていれば、今起きる", () => {
    expect(nextWake([start(queued, T0)], T0 + 2 * RUNNING_TIMEOUT_MS)).toBe(T0 + 2 * RUNNING_TIMEOUT_MS);
  });
});
