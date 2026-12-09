export interface AppConfig {
  /** 日の変わり目を決めるタイムゾーン。IANA の名前。 */
  readonly timeZone: string;
}

/** Access の門番の設定。 */
export interface AccessConfig {
  /** Access の JWT を出す team。`https://<team 名>.cloudflareaccess.com`。 */
  readonly issuer: string;
  /** Access のアプリの AUD。 */
  readonly audience: string;
}

/** 設定の間違い。文には項目の名前と直し方だけを書き、値は入れない。 */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

const TEAM_DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?\.cloudflareaccess\.com$/;
const AUDIENCE = /^[0-9a-f]{64}$/;

// wrangler.example.jsonc の例の値。形は正しいので、書き換え忘れると門番が黙って働くように見える。
// 確かめる前に ConfigError にして、500 の misconfigured を返す。
const EXAMPLE_TEAM_DOMAIN = "example.cloudflareaccess.com";
const EXAMPLE_AUDIENCE = /^0{64}$/;

export function readConfig(vars: { readonly TIME_ZONE?: unknown }): AppConfig {
  const { TIME_ZONE: timeZone } = vars;
  if (typeof timeZone !== "string" || !isTimeZone(timeZone)) {
    throw new ConfigError("Set TIME_ZONE to an IANA time zone name");
  }
  return { timeZone };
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

function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return name !== "";
  } catch {
    return false;
  }
}
