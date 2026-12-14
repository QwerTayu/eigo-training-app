export interface AppConfig {
  /** 日の変わり目を決めるタイムゾーン。IANA の名前。 */
  readonly timeZone: string;
  /** 帳面（Durable Object）の名前。変えると、空の帳面から始まる。前の帳面は消えずに残る。 */
  readonly notebook: string;
}

/** Access の門番の設定。 */
export interface AccessConfig {
  /** Access の JWT を出す team。`https://<team 名>.cloudflareaccess.com`。 */
  readonly issuer: string;
  /** Access のアプリの AUD。 */
  readonly audience: string;
}

/** Claude に頼むための設定。 */
export interface ClaudeConfig {
  readonly apiKey: string;
  /** `/v1/messages` の前まで。本番の入口は、いつも ANTHROPIC_API_URL。 */
  readonly baseUrl: string;
  readonly model: string;
}

/** Cloudflare Mesh の先の Ollama に頼むための設定。 */
export interface QwenConfig {
  /** `http://<Mesh の IPv4>:<ポート>`。`/api/chat` の前まで。 */
  readonly url: string;
  readonly model: string;
}

export const ANTHROPIC_API_URL = "https://api.anthropic.com";

/** 設定の間違い。文には項目の名前と直し方だけを書き、値は入れない。 */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

const TEAM_DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?\.cloudflareaccess\.com$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
// Mesh は名前ではなく IP で届けるので、IPv4 だけを受ける。
const QWEN_URL = /^http:\/\/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(:\d{1,5})?$/;
const AUDIENCE = /^[0-9a-f]{64}$/;
const NOTEBOOK = /^[a-z0-9][a-z0-9-]{0,39}$/;
// サービストークンの Client ID の形。Cloudflare の文書の例（<32 桁の 16 進>.access）による。
const CLIENT_ID = /^[0-9a-f]{32}\.access$/;
/** NOTEBOOK_NAME を書かないときの帳面の名前。 */
export const DEFAULT_NOTEBOOK = "me";

// wrangler.example.jsonc の例の値。形は正しいので、書き換え忘れると門番が黙って働くように見える。
// 確かめる前に ConfigError にして、500 の misconfigured を返す。
const EXAMPLE_TEAM_DOMAIN = "example.cloudflareaccess.com";
const EXAMPLE_AUDIENCE = /^0{64}$/;
const EXAMPLE_QWEN_HOST = "192.0.2.1";
const EXAMPLE_CLIENT_ID = /^0{32}\.access$/;

export function readConfig(vars: { readonly TIME_ZONE?: unknown; readonly NOTEBOOK_NAME?: unknown }): AppConfig {
  const { TIME_ZONE: timeZone, NOTEBOOK_NAME: notebook = DEFAULT_NOTEBOOK } = vars;
  if (typeof timeZone !== "string" || !isTimeZone(timeZone)) {
    throw new ConfigError("Set TIME_ZONE to an IANA time zone name");
  }
  if (typeof notebook !== "string" || !NOTEBOOK.test(notebook)) {
    throw new ConfigError("Write NOTEBOOK_NAME with lowercase letters, digits and hyphens, up to 40 characters");
  }
  return { timeZone, notebook };
}

/** 門番の vars を確かめて型に直す。1 か所でも間違っていれば ConfigError にする。 */
export function readAccessConfig(vars: { readonly ACCESS_TEAM_DOMAIN?: unknown; readonly ACCESS_AUD?: unknown }): AccessConfig {
  const { ACCESS_TEAM_DOMAIN: teamDomain, ACCESS_AUD: audience } = vars;
  if (typeof teamDomain !== "string" || !TEAM_DOMAIN.test(teamDomain)) {
    throw new ConfigError("Write ACCESS_TEAM_DOMAIN as <team name>.cloudflareaccess.com");
  }
  if (typeof audience !== "string" || !AUDIENCE.test(audience)) {
    throw new ConfigError("Set ACCESS_AUD to the Access app's AUD (64 hex digits)");
  }
  if (teamDomain === EXAMPLE_TEAM_DOMAIN) {
    throw new ConfigError("ACCESS_TEAM_DOMAIN is still the example value. Set your own Access team domain");
  }
  if (EXAMPLE_AUDIENCE.test(audience)) {
    throw new ConfigError("ACCESS_AUD is still the example value. Set the AUD of your own Access app");
  }
  return { issuer: `https://${teamDomain}`, audience };
}

/**
 * 日報の GET /api/report を読んでよい、Access のサービストークンの Client ID。書かなければ null で、どのサービストークンも通さない。
 * Client ID は秘密ではないが、自分の環境の値なので wrangler.jsonc にだけ書く。Client Secret は日報の仕組みの側にだけ置く。
 */
export function readReportClient(vars: { readonly ACCESS_REPORT_CLIENT_ID?: unknown }): string | null {
  const { ACCESS_REPORT_CLIENT_ID: clientId } = vars;
  if (clientId === undefined) return null;
  if (typeof clientId !== "string" || !CLIENT_ID.test(clientId)) {
    throw new ConfigError("Write ACCESS_REPORT_CLIENT_ID as the service token's Client ID (<32 hex digits>.access)");
  }
  if (EXAMPLE_CLIENT_ID.test(clientId)) {
    throw new ConfigError("ACCESS_REPORT_CLIENT_ID is still the example value. Set the Client ID of your own service token");
  }
  return clientId;
}

/** Anthropic の API に送る設定。鍵は secret の ANTHROPIC_API_KEY にしか置かない。 */
export function readClaudeConfig(
  vars: { readonly ANTHROPIC_API_KEY?: unknown; readonly CLAUDE_MODEL?: unknown },
  baseUrl = ANTHROPIC_API_URL,
): ClaudeConfig {
  const { ANTHROPIC_API_KEY: apiKey } = vars;
  if (typeof apiKey !== "string" || apiKey.trim() === "") {
    throw new ConfigError("Set the ANTHROPIC_API_KEY secret with wrangler secret put");
  }
  return { apiKey: apiKey.trim(), baseUrl, model: readClaudeModel(vars) };
}

export function readClaudeModel(vars: { readonly CLAUDE_MODEL?: unknown }): string {
  return readModel(vars.CLAUDE_MODEL, "CLAUDE_MODEL");
}

export function readQwenConfig(vars: { readonly QWEN_URL?: unknown; readonly QWEN_MODEL?: unknown }): QwenConfig {
  const { QWEN_URL: url, QWEN_MODEL: model } = vars;
  const parts = typeof url === "string" ? QWEN_URL.exec(url) : null;
  if (!parts || parts.slice(1, 5).some((octet) => Number(octet) > 255)) {
    throw new ConfigError("Write QWEN_URL as http://<IPv4 address on Cloudflare Mesh>:<port>");
  }
  if (parts.slice(1, 5).join(".") === EXAMPLE_QWEN_HOST) {
    throw new ConfigError("QWEN_URL is still the example value. Set the Mesh address of your Ollama");
  }
  return { url: parts[0], model: readModel(model, "QWEN_MODEL") };
}

function readModel(value: unknown, name: string): string {
  if (typeof value !== "string" || !MODEL.test(value)) throw new ConfigError(`Set ${name} to a model name`);
  return value;
}

function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return name !== "";
  } catch {
    return false;
  }
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const SUBJECT = /^(https:\/\/[^\s]+|mailto:[^\s@]+@[^\s@]+)$/;

/**
 * 通知を送る鍵（VAPID）。VAPID_PUBLIC_KEY を書かなければ null で、通知は使わない。
 * 公開鍵と連絡先は vars に、秘密鍵は secret の VAPID_PRIVATE_KEY にだけ置く。
 */
export function readPushConfig(vars: {
  readonly VAPID_PUBLIC_KEY?: unknown;
  readonly VAPID_PRIVATE_KEY?: unknown;
  readonly VAPID_SUBJECT?: unknown;
}): { readonly publicKey: string; readonly privateKey: string; readonly subject: string } | null {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = vars;
  if (publicKey === undefined) return null;
  // 非圧縮の公開鍵は 65 バイトで、base64url では 87 文字。秘密鍵の d は 32 バイトで 43 文字。
  if (typeof publicKey !== "string" || publicKey.length !== 87 || !BASE64URL.test(publicKey)) {
    throw new ConfigError("Set VAPID_PUBLIC_KEY to the uncompressed P-256 public key in base64url (87 characters)");
  }
  if (typeof privateKey !== "string" || privateKey.trim().length !== 43 || !BASE64URL.test(privateKey.trim())) {
    throw new ConfigError("Set the VAPID_PRIVATE_KEY secret with wrangler secret put (the P-256 private key d in base64url)");
  }
  if (typeof subject !== "string" || !SUBJECT.test(subject)) {
    throw new ConfigError("Set VAPID_SUBJECT to an https:// URL or a mailto: address");
  }
  return { publicKey, privateKey: privateKey.trim(), subject };
}
