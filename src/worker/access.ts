import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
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
 * このアプリのために Access が出した、切れていない JWT が付いているか。確かめられなければ reject する。
 * 誰を通すかは Access のポリシーが決めるので、ここでは JWT の出どころ・宛先・期限・署名だけを見る。
 */
export async function isSignedIn(request: Request, { issuer, audience }: AccessConfig): Promise<boolean> {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (token === null) return false;
  try {
    await jwtVerify(token, keysOf(issuer), { algorithms: ["RS256"], issuer, audience, requiredClaims: ["exp"] });
    return true;
  } catch (error) {
    if (!BAD_TOKEN.some((type) => error instanceof type)) throw error;
    // 「unexpected "aud" claim value」のような文で、JWT の中身は入らない。
    console.warn(`Rejected the Access JWT: ${error}`);
    return false;
  }
}
