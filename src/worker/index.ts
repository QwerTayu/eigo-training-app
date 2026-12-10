// 本番の入口。画面のファイルは、Worker を呼ぶ前に Cloudflare が返す（wrangler の assets）。
import { visitorOf } from "./access.ts";
import { type Admit, createApp, REPORT_PATH, refuse } from "./app.ts";
import { readAccessConfig, readReportClient } from "./config.ts";

/** ログインした人は、どの経路にも通す。サービストークンは、ACCESS_REPORT_CLIENT_ID のものが日報を読むときだけ通す。 */
const admitVisitor: Admit = async (request, env) => {
  const visitor = await visitorOf(request, readAccessConfig(env));
  if (visitor === null) return refuse("signIn");
  if (visitor.kind === "person") return null;
  const { method, url } = request;
  const { pathname } = new URL(url);
  const readsReport = method === "GET" && pathname === REPORT_PATH;
  if (visitor.kind === "serviceToken" && readsReport && visitor.clientId === readReportClient(env)) return null;
  console.warn(`Refused ${visitor.kind} access to ${method} ${pathname}`);
  return refuse("forbidden");
};

export { Notebook } from "./notebook.ts";
export default createApp(admitVisitor);
