// Cloudflare Access の代わり。鍵は、その場で作る。
import { createHmac, generateKeyPairSync, type KeyObject, randomBytes } from "node:crypto";
import { SignJWT } from "jose";

interface SigningKey {
  readonly kid: string;
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
}

export function makeSigningKey(kid: string): SigningKey {
  return { kid, ...generateKeyPairSync("rsa", { modulusLength: 2048 }) };
}

interface TokenOptions {
  readonly key?: SigningKey;
  readonly alg?: string;
  /** 正しい中身のうち、変えるもの。undefined にした項目は、入らない。 */
  readonly claims?: Readonly<Record<string, unknown>>;
}

/**
 * Access の team。Worker が公開鍵を取りに来る URL は本番と同じで、テストの中ではここが答える。
 * wrangler の test harness は、Worker の外への fetch を、このプロセスの `globalThis.fetch` で送る。
 */
export class FakeAccess {
  // wrangler.example.jsonc の例の値は readAccessConfig が断るので、別の名前にする。
  readonly teamDomain = "test-team.cloudflareaccess.com";
  readonly audience = randomBytes(32).toString("hex");
  readonly key = makeSigningKey("current");
  /** 公開鍵の一覧の代わりに返すもの。 */
  broken: (() => Response) | null = null;

  /** 返した関数を呼ぶと、元に戻る。 */
  install(): () => void {
    const real = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.href !== `https://${this.teamDomain}/cdn-cgi/access/certs`) return real(input, init);
      return this.broken?.() ?? Response.json({ keys: [{ ...jwk(this.key), alg: "RS256" }] });
    };
    return () => {
      globalThis.fetch = real;
    };
  }

  /** ログインした人に Access が付ける JWT。 */
  token({ key = this.key, alg = "RS256", claims = {} }: TokenOptions = {}): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      iss: `https://${this.teamDomain}`,
      aud: [this.audience],
      email: "someone@example.com",
      sub: "me",
      type: "app",
      iat: now,
      nbf: now,
      exp: now + 3600,
      ...claims,
    };
    return new SignJWT(payload).setProtectedHeader({ alg, kid: key.kid, typ: "JWT" }).sign(key.privateKey);
  }

  /** サービストークンで通ったリクエストに Access が付ける JWT。email と nbf がなく、sub は空で、common_name が Client ID。 */
  serviceToken(clientId: string, options: TokenOptions = {}): Promise<string> {
    const claims = { email: undefined, nbf: undefined, sub: "", common_name: clientId, ...options.claims };
    return this.token({ ...options, claims });
  }
}

const jwk = ({ kid, publicKey }: SigningKey) => ({ ...publicKey.export({ format: "jwk" }), kid, use: "sig" });

/** 署名を付けない JWT。 */
export function unsigned(token: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  return `${header}.${token.split(".")[1]}.`;
}

/** 公開鍵を、HS256 の合い言葉として使った JWT。 */
export function signedWithPublicKey(token: string, { kid, publicKey }: SigningKey): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", kid, typ: "JWT" })).toString("base64url");
  const body = `${header}.${token.split(".")[1]}`;
  const secret = publicKey.export({ format: "pem", type: "spki" });
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}
