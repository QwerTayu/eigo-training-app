// 通知（Web Push）の送り主の鍵（VAPID）を作る。
// 秘密鍵は画面にもファイルにも出さず、wrangler secret put VAPID_PRIVATE_KEY の標準入力にだけ渡す。
// 公開鍵だけを出すので、wrangler.jsonc の vars の VAPID_PUBLIC_KEY に書く。
// 作り直すと、登録してあった端末には届かなくなる。設定の画面で、通知を受け取り直す。
import { spawn } from "node:child_process";

const toBase64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
const { d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
const publicKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
if (d === undefined) throw new Error("The private key has no d");

const wrangler = spawn("npx", ["wrangler", "secret", "put", "VAPID_PRIVATE_KEY"], { stdio: ["pipe", "inherit", "inherit"] });
wrangler.stdin.end(d);
const code = await new Promise<number | null>((resolve) => wrangler.on("close", resolve));
if (code !== 0) {
  console.error("wrangler secret put failed. Nothing was saved; run this again.");
  process.exit(1);
}
console.log(`\nVAPID_PUBLIC_KEY for the vars in wrangler.jsonc:\n${publicKey}`);
