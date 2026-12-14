import { describe, expect, test } from "vitest";
import {
  ANTHROPIC_API_URL,
  ConfigError,
  readAccessConfig,
  readClaudeConfig,
  readConfig,
  readPushConfig,
  readQwenConfig,
  readReportClient,
} from "./config.ts";

const AUD = "0123456789abcdef".repeat(4);

describe("readConfig", () => {
  test("IANA のタイムゾーンを受け取る", () => {
    expect(readConfig({ TIME_ZONE: "Asia/Tokyo" })).toEqual({ timeZone: "Asia/Tokyo", notebook: "me" });
    expect(readConfig({ TIME_ZONE: "UTC" })).toEqual({ timeZone: "UTC", notebook: "me" });
  });

  test("ないか、知らない名前なら ConfigError", () => {
    for (const TIME_ZONE of [undefined, "", "Mars/Olympus", 9]) expect(() => readConfig({ TIME_ZONE })).toThrow(ConfigError);
  });

  test("NOTEBOOK_NAME で帳面の名前を変えられる", () => {
    expect(readConfig({ TIME_ZONE: "UTC", NOTEBOOK_NAME: "me-2" })).toEqual({ timeZone: "UTC", notebook: "me-2" });
  });

  test("帳面の名前の形が違えば ConfigError", () => {
    for (const NOTEBOOK_NAME of ["", "Me", "me 2", "-me", "a".repeat(41), 2]) {
      expect(() => readConfig({ TIME_ZONE: "UTC", NOTEBOOK_NAME })).toThrow(ConfigError);
    }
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

describe("readReportClient", () => {
  const CLIENT_ID = "0123456789abcdef".repeat(2) + ".access";

  test("サービストークンの Client ID を読む。書かなければ null で、どのサービストークンも通さない", () => {
    expect(readReportClient({ ACCESS_REPORT_CLIENT_ID: CLIENT_ID })).toBe(CLIENT_ID);
    expect(readReportClient({})).toBeNull();
  });

  test("形が違うか、wrangler.example.jsonc の例の値のままなら ConfigError", () => {
    for (const ACCESS_REPORT_CLIENT_ID of ["", CLIENT_ID.toUpperCase(), CLIENT_ID.slice(1), ` ${CLIENT_ID}`, "0123456789abcdef".repeat(2), 1]) {
      expect(() => readReportClient({ ACCESS_REPORT_CLIENT_ID })).toThrow(ConfigError);
    }
    expect(() => readReportClient({ ACCESS_REPORT_CLIENT_ID: `${"0".repeat(32)}.access` })).toThrow(/example value/);
  });
});

describe("readClaudeConfig", () => {
  test("鍵とモデルを読み、送り先はいつも Anthropic の API", () => {
    expect(readClaudeConfig({ ANTHROPIC_API_KEY: " test-key ", CLAUDE_MODEL: "claude-test-model" })).toEqual({
      apiKey: "test-key",
      baseUrl: ANTHROPIC_API_URL,
      model: "claude-test-model",
    });
  });

  test("鍵がないか空なら、secret を入れるよう ConfigError で知らせる", () => {
    for (const ANTHROPIC_API_KEY of [undefined, "", "  ", 3]) {
      expect(() => readClaudeConfig({ ANTHROPIC_API_KEY, CLAUDE_MODEL: "claude-test-model" })).toThrow(/ANTHROPIC_API_KEY/);
    }
  });

  test("モデルの名前がなければ ConfigError", () => {
    for (const CLAUDE_MODEL of [undefined, "", "has space", 5]) {
      expect(() => readClaudeConfig({ ANTHROPIC_API_KEY: "test-key", CLAUDE_MODEL })).toThrow(ConfigError);
    }
  });
});

describe("readQwenConfig", () => {
  test("Mesh の IPv4 とポートの URL と、モデルを読む", () => {
    expect(readQwenConfig({ QWEN_URL: "http://198.51.100.7:11434", QWEN_MODEL: "qwen-test:8b" })).toEqual({
      url: "http://198.51.100.7:11434",
      model: "qwen-test:8b",
    });
  });

  test("wrangler.example.jsonc の例の値のままなら ConfigError", () => {
    expect(() => readQwenConfig({ QWEN_URL: "http://192.0.2.1:11434", QWEN_MODEL: "qwen-test:8b" })).toThrow(/example value/);
  });

  test("名前の URL、https、パス付き、範囲の外の数は ConfigError。Mesh は IP でしか届かない", () => {
    for (const QWEN_URL of [
      "http://ollama.example.com:11434",
      "https://198.51.100.7:11434",
      "http://198.51.100.7:11434/api",
      "http://198.51.100.300:11434",
      "198.51.100.7:11434",
      undefined,
    ]) {
      expect(() => readQwenConfig({ QWEN_URL, QWEN_MODEL: "qwen-test:8b" }), String(QWEN_URL)).toThrow(ConfigError);
    }
  });
});

describe("readPushConfig", () => {
  const publicKey = `B${"A".repeat(86)}`;
  const privateKey = "a".repeat(43);

  test("公開鍵がなければ null で、通知は使わない", () => {
    expect(readPushConfig({})).toBeNull();
  });

  test("公開鍵・秘密鍵・連絡先がそろえば、秘密鍵の前後の空白を落として返す", () => {
    expect(readPushConfig({ VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: ` ${privateKey}\n`, VAPID_SUBJECT: "https://example.com" })).toEqual({
      publicKey,
      privateKey,
      subject: "https://example.com",
    });
    expect(readPushConfig({ VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: "mailto:me@example.com" })?.subject).toBe(
      "mailto:me@example.com",
    );
  });

  test("形の違う鍵、秘密鍵のない設定、http の連絡先は ConfigError にし、文に値を入れない", () => {
    const cases = [
      { VAPID_PUBLIC_KEY: "short", VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: "https://example.com" },
      { VAPID_PUBLIC_KEY: publicKey, VAPID_SUBJECT: "https://example.com" },
      { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: `${privateKey}=`, VAPID_SUBJECT: "https://example.com" },
      { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: "http://example.com" },
    ];
    for (const vars of cases) {
      expect(() => readPushConfig(vars)).toThrow(ConfigError);
      try {
        readPushConfig(vars);
      } catch (error) {
        expect(String(error)).not.toContain(privateKey);
      }
    }
  });
});
