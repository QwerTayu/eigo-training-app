import { describe, expect, test } from "vitest";
import { addDays, type Day, dayAt, daysBetween, parseDay, weekStart } from "./day.ts";

const day = (value: string) => parseDay(value) ?? expect.unreachable(value);

describe("dayAt", () => {
  test("日の変わり目は TIME_ZONE で決まる", () => {
    const instant = Date.parse("2026-12-08T15:30:00Z");
    expect(dayAt(instant, "Asia/Tokyo")).toBe("2026-12-09");
    expect(dayAt(instant, "UTC")).toBe("2026-12-08");
    expect(dayAt(instant, "America/Los_Angeles")).toBe("2026-12-08");
  });
});

describe("parseDay", () => {
  test("暦にない日と、形の違うものは Day にしない", () => {
    expect(parseDay("2026-12-09")).toBe("2026-12-09");
    expect(parseDay("2028-02-29")).toBe("2028-02-29");
    for (const wrong of ["2026-02-29", "2026-13-01", "2026-12-9", "20261209", ""]) expect(parseDay(wrong)).toBeNull();
  });
});

describe("addDays", () => {
  test("月と年をまたぐ", () => {
    expect(addDays(day("2026-12-31"), 1)).toBe("2027-01-01");
    expect(addDays(day("2027-03-01"), -1)).toBe("2027-02-28");
  });
});

describe("daysBetween", () => {
  test("月と年をまたいで日数を数え、前の日なら負にする", () => {
    expect(daysBetween(day("2026-12-30"), day("2027-01-02"))).toBe(3);
    expect(daysBetween(day("2028-02-28"), day("2028-03-01"))).toBe(2);
    expect(daysBetween(day("2026-12-09"), day("2026-12-09"))).toBe(0);
    expect(daysBetween(day("2026-12-09"), day("2026-12-02"))).toBe(-7);
  });
});

describe("weekStart", () => {
  test("週は月曜に始まる", () => {
    const monday = "2026-12-07";
    for (const value of ["2026-12-07", "2026-12-09", "2026-12-13"]) expect(weekStart(day(value))).toBe(monday);
    expect(weekStart(day("2026-12-14"))).toBe("2026-12-14");
    expect(weekStart(day("2027-01-01"))).toBe<Day>(day("2026-12-28"));
  });
});
