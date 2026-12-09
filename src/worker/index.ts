// 本番の入口。画面のファイルは、Worker を呼ぶ前に Cloudflare が返す（wrangler の assets）。
import { isSignedIn } from "./access.ts";
import { type Admit, createApp, refuse } from "./app.ts";
import { readAccessConfig } from "./config.ts";

const admitSignedIn: Admit = async (request, env) =>
  (await isSignedIn(request, readAccessConfig(env))) ? null : refuse("signIn");

export { Notebook } from "./notebook.ts";
export default createApp(admitSignedIn);
