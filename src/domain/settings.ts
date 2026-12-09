import { InvalidInput, readRecord, readText } from "./parse.ts";

/** 文を作る LLM。claude は Anthropic の API、qwen は Cloudflare Mesh の先の Ollama。 */
export type ProviderName = "claude" | "qwen";
const PROVIDERS: ReadonlySet<unknown> = new Set<ProviderName>(["claude", "qwen"]);

/** 帳面に置く設定。`PUT /api/settings` で丸ごと入れ替える。 */
export interface Settings {
  /** これから作る仕事が使う LLM。動いている仕事は、作ったときの LLM のまま。 */
  readonly provider: ProviderName;
  /** カードの文を作る場面。LLM は、この中から場面を選ぶ。 */
  readonly scenes: readonly string[];
}

/** 誰のものでもない見本。自分の場面は `PUT /api/settings` で入れる。 */
export const DEFAULT_SETTINGS: Settings = {
  provider: "claude",
  scenes: [
    "職場で進み具合を報告する",
    "上司に相談する",
    "会議で意見を言う",
    "店で頼む",
    "道や交通で困る",
    "住まいのトラブルを伝える",
    "雑談で自分のことを話す",
  ],
};

const MAX_SCENES = 20;
const MAX_SCENE = 30;

/** 届いた設定を確かめて型に直す。1 か所でも間違っていれば InvalidInput にする。 */
export function parseSettings(value: unknown): Settings {
  const { provider, scenes } = readRecord(value, "the settings");
  if (!PROVIDERS.has(provider)) throw new InvalidInput('Set provider to "claude" or "qwen"');
  if (!Array.isArray(scenes) || scenes.length === 0 || scenes.length > MAX_SCENES) {
    throw new InvalidInput(`Write scenes as a list of 1 to ${MAX_SCENES} names`);
  }
  const names = scenes.map((scene: unknown, i) => readText(scene, `scenes[${i}]`, MAX_SCENE));
  if (new Set(names).size !== names.length) throw new InvalidInput("Give each scene its own name");
  return { provider: provider as ProviderName, scenes: names };
}
