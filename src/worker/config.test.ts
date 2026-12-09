import { describe, expect, test } from "vitest";
import { ConfigError, readAccessConfig, readConfig } from "./config.ts";

const AUD = "0123456789abcdef".repeat(4);

describe("readConfig", () => {
  test("IANA のタイムゾーンを受け取る", () => {
    expect(readConfig({ TIME_ZONE: "Asia/Tokyo" })).toEqual({ timeZone: "Asia/Tokyo" });
    expect(readConfig({ TIME_ZONE: "UTC" })).toEqual({ timeZone: "UTC" });
  });

  test("ないか、知らない名前なら ConfigError", () => {
    for (const TIME_ZONE of [undefined, "", "Mars/Olympus", 9]) expect(() => readConfig({ TIME_ZONE })).toThrow(ConfigError);
  });
});

describe("readAccessConfig", () => {
  test("team のドメインから JWT の出どころを作る", () => {
    expect(readAccessConfig({ ACCESS_TEAM_DOMAIN: "test-team.cloudflareaccess.com", ACCESS_AUD: AUD })).toEqual({
      issuer: "https://test-team.cloudflareaccess.com",
      audience: AUD,
    });
  });

  test("wrangler.example.jsonc の例の値のままなら ConfigError", () => {
    expect(() => readAccessConfig({ ACCESS_TEAM_DOMAIN: "example.cloudflareaccess.com", ACCESS_AUD: AUD })).toThrow(
      /example value/,
    );
    expect(() => readAccessConfig({ ACCESS_TEAM_DOMAIN: "test-team.cloudflareaccess.com", ACCESS_AUD: "0".repeat(64) })).toThrow(
      /example value/,
    );
  });

  test("形の違う team と AUD は ConfigError", () => {
    for (const ACCESS_TEAM_DOMAIN of ["https://test-team.cloudflareaccess.com", "test-team.example.com", undefined]) {
      expect(() => readAccessConfig({ ACCESS_TEAM_DOMAIN, ACCESS_AUD: AUD })).toThrow(ConfigError);
    }
    for (const ACCESS_AUD of [AUD.toUpperCase(), AUD.slice(1), undefined]) {
      expect(() => readAccessConfig({ ACCESS_TEAM_DOMAIN: "test-team.cloudflareaccess.com", ACCESS_AUD })).toThrow(ConfigError);
    }
  });
});
