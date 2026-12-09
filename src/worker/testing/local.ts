// wrangler.example.jsonc の Worker を、workerd で動かす。差し替えるのは入口・vars・画面のファイルだけ。
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestHarness, experimental_readRawConfig, type TestHarness } from "wrangler";

export const { rawConfig: example } = experimental_readRawConfig({ config: "wrangler.example.jsonc" });
export type Vars = NonNullable<typeof example.vars>;

/** `main` を渡さなければ、本番の入口を動かす。 */
export async function startApp(options: { readonly vars?: Vars; readonly main?: string } = {}): Promise<TestHarness> {
  const { build: _, routes: __, ...config } = example;
  const app = createTestHarness({
    workers: [
      {
        config: {
          ...config,
          ...(options.main === undefined ? {} : { main: options.main }),
          vars: { ...config.vars, ...options.vars },
          // 本番の入口には、Cloudflare を通ったときと同じ https で届いたことにする。
          ...(options.main === undefined ? { dev: { upstream_protocol: "https" as const } } : {}),
          assets: { ...config.assets, directory: mkdtempSync(join(tmpdir(), "eigo-web-")) },
        },
      },
    ],
  });
  await app.listen();
  return app;
}
