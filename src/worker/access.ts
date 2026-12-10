import { createRemoteJWKSet, errors, type JWTPayload, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { AccessConfig } from "./config.ts";

/** JWT のほうが悪く、ログインし直せば直るもの。ほかの失敗は、公開鍵を取れないなど、こちらで確かめられなかったもの。 */
const BAD_TOKEN = [
  errors.JWTExpired,
  errors.JWTClaimValidationFailed,
  errors.JWTInvalid,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JWKSNoMatchingKey,
  errors.JWKSMultipleMatchingKeys,
  errors.JOSEAlgNotAllowed,
  errors.JOSENotSupported,
];

/**
 * team の公開鍵。jose が 10 分間取っておき、知らない鍵の JWT が来たら、30 秒に 1 度まで取り直す。
 * 取り直せなければ、前の鍵は使わずに失敗する。
 */
const keysByIssuer = new Map<string, JWTVerifyGetKey>();

function keysOf(issuer: string): JWTVerifyGetKey {
  const known = keysByIssuer.get(issuer);
  if (known) return known;
  const keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer));
  keysByIssuer.set(issuer, keys);
  return keys;
}

/**
 * Access が通した相手。誰を通すかは Access のポリシーが決め、ここでは JWT の中身で見分けるだけ。
 * 見分け方は https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/ の
 * 中身の例による。ログインした人の JWT には email があり、サービストークンの JWT には email がなく、common_name に Client ID が入る。
 */
export type Visitor =
  | { readonly kind: "person" }
  | { readonly kind: "serviceToken"; readonly clientId: string }
  /** email も common_name もない。どの経路にも通さない。 */
  | { readonly kind: "unidentified" };

/**
 * このアプリのために Access が出した、切れていない JWT の相手。JWT がないか正しくなければ null。確かめられなければ reject する。
 * JWT の出どころ・宛先・期限・署名を確かめてから、中身で相手を見分ける。
 */
export async function visitorOf(request: Request, { issuer, audience }: AccessConfig): Promise<Visitor | null> {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (token === null) return null;
  try {
    const { payload } = await jwtVerify(token, keysOf(issuer), { algorithms: ["RS256"], issuer, audience, requiredClaims: ["exp"] });
    return visitorIn(payload);
  } catch (error) {
    if (!BAD_TOKEN.some((type) => error instanceof type)) throw error;
    // 「unexpected "aud" claim value」のような文で、JWT の中身は入らない。
    console.warn(`Rejected the Access JWT: ${error}`);
    return null;
  }
}

/** common_name があれば、email があってもサービストークンと見る。通す経路の狭いほうに倒す。 */
function visitorIn({ email, common_name: clientId }: JWTPayload): Visitor {
  if (typeof clientId === "string" && clientId !== "") return { kind: "serviceToken", clientId };
  if (typeof email === "string" && email !== "") return { kind: "person" };
  return { kind: "unidentified" };
}
