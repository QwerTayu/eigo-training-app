/**
 * Service Worker がリクエストにどう答えるか。null なら手を出さず、そのままネットに通す。
 * /api と Access の経路（/cdn-cgi/）は、いつもネットから取り、取っておかない。
 */
export type Strategy = "network-first" | "cache-first" | null;

export function strategyFor({ method, url }: { readonly method: string; readonly url: string }, origin: string): Strategy {
  const { origin: from, pathname } = new URL(url);
  if (method !== "GET" || from !== origin) return null;
  if (/^\/(api|cdn-cgi)(\/|$)/.test(pathname)) return null;
  // 名前に中身のハッシュが入った、変わらないファイル。
  if (pathname.startsWith("/assets/")) return "cache-first";
  return "network-first";
}
