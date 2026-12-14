// Web Push で、端末に通知を送る。本文は RFC 8291（aes128gcm）で包み、送り主は RFC 8292（VAPID）で名乗る。
// 包むのも名乗るのも WebCrypto だけで行い、ライブラリは使わない。
import { InvalidInput, readRecord } from "../domain/parse.ts";

/** 端末が `PushManager.subscribe()` で出した、送り先と鍵。 */
export interface PushSubscription {
  /** 送り先。Apple・Google・Mozilla・Microsoft の push サービスの https の URL。 */
  readonly endpoint: string;
  /** 端末の公開鍵（P-256 の非圧縮の 65 バイト）を base64url にしたもの。 */
  readonly p256dh: string;
  /** 端末の認証の秘密（16 バイト）を base64url にしたもの。 */
  readonly auth: string;
}

/** 送り主の鍵（VAPID）。公開鍵は画面にも渡し、秘密鍵は Worker の secret にだけ置く。 */
export interface VapidKeys {
  /** P-256 の非圧縮の公開鍵（65 バイト）を base64url にしたもの。 */
  readonly publicKey: string;
  /** P-256 の秘密鍵の d（32 バイト）を base64url にしたもの。 */
  readonly privateKey: string;
  /** push サービスが困ったときに連絡する先。`https://` の URL か `mailto:`。 */
  readonly subject: string;
}

/** 送った結果。gone は、端末が通知を止めたか、送り先が消えた。その送り先は捨てる。 */
export type PushResult = { readonly kind: "sent" } | { readonly kind: "gone" } | { readonly kind: "failed"; readonly status: number | null };

/** 包むときの記録の大きさ。本文は 1 つの記録に収める。 */
const RECORD_SIZE = 4096;
/** 本文の上限。記録の大きさから、区切りの 1 バイトと AES-GCM の 16 バイトを引いた分より小さくする。 */
export const MAX_PAYLOAD = 3000;
/** 届かないまま待たせる長さ。時刻の通知なので、1 時間で捨ててもらう。 */
const TTL_SECONDS = 3600;
/** VAPID の JWT の有効な長さ。上限は 24 時間。 */
const JWT_SECONDS = 12 * 3600;

const encoder = new TextEncoder();

/** P-256 の鍵の JWK。Worker と Node の型の名前の違いを避けるため、使う欄だけをここで書く。 */
export interface Jwk {
  readonly kty: string;
  readonly crv?: string;
  readonly x?: string;
  readonly y?: string;
  readonly d?: string;
}

/** WebCrypto の鍵。Worker と Node（テストの型）のどちらでも通るよう、crypto.subtle の答えから型を取る。 */
type Key = Awaited<ReturnType<typeof crypto.subtle.importKey>>;
type EcdhParams = Parameters<typeof crypto.subtle.deriveBits>[0];

export interface KeyPair {
  readonly publicKey: Key;
  readonly privateKey: Key;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): Uint8Array {
  const base64 = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  parts.reduce((at, part) => (out.set(part, at), at + part.length), 0);
  return out;
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const imported = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", imported, data));
}

/** HKDF（RFC 5869）。出すのは 32 バイトまでなので、展開は 1 回で済む。 */
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const prk = await hmac(salt, ikm);
  return (await hmac(prk, concat(info, new Uint8Array([1])))).slice(0, length);
}

/** 非圧縮の公開鍵（65 バイト）を、JWK の x と y にする。 */
function jwkOf(publicKey: Uint8Array, d?: string): Jwk {
  if (publicKey.length !== 65 || publicKey[0] !== 4) throw new Error("Expected an uncompressed P-256 public key");
  const jwk: Jwk = {
    kty: "EC",
    crv: "P-256",
    x: toBase64Url(publicKey.slice(1, 33)),
    y: toBase64Url(publicKey.slice(33, 65)),
  };
  return d === undefined ? jwk : { ...jwk, d };
}

/**
 * ECDH の相手の公開鍵。workerd の型は欄の名前を `$public` と書くが、動くときに読むのは WebCrypto の `public`。
 */
function ecdhWith(key: Key): EcdhParams {
  return { name: "ECDH", public: key } as unknown as EcdhParams;
}

/** 包むときの、送り主の使い捨ての鍵と salt。テストは RFC 8291 の付録の値を渡す。 */
export interface EncryptionSeed {
  readonly privateKey: string;
  readonly publicKey: string;
  readonly salt: Uint8Array;
}

async function newSeed(): Promise<EncryptionSeed> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as KeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as Jwk;
  const publicKey = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  return { privateKey: jwk.d ?? "", publicKey: toBase64Url(publicKey), salt: crypto.getRandomValues(new Uint8Array(16)) };
}

/** 本文を、端末の鍵で RFC 8291 の aes128gcm に包む。答えは、見出し（salt・記録の大きさ・送り主の公開鍵）と暗号文をつないだもの。 */
export async function encryptPayload(plaintext: Uint8Array, target: Pick<PushSubscription, "p256dh" | "auth">, seed?: EncryptionSeed): Promise<Uint8Array> {
  if (plaintext.length > MAX_PAYLOAD) throw new Error(`Keep the payload under ${MAX_PAYLOAD} bytes`);
  const { privateKey, publicKey, salt } = seed ?? (await newSeed());
  const uaPublic = fromBase64Url(target.p256dh);
  const asPublic = fromBase64Url(publicKey);
  const asPrivate = await crypto.subtle.importKey("jwk", jwkOf(asPublic, privateKey), { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits(ecdhWith(uaKey), asPrivate, 256));

  const keyInfo = concat(encoder.encode("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hkdf(fromBase64Url(target.auth), ecdhSecret, keyInfo, 32);
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);

  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // 記録は 1 つだけなので、本文のあとに、最後の記録の区切り 0x02 を置く。詰め物は入れない。
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, concat(plaintext, new Uint8Array([2]))));
  const header = new Uint8Array(21);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  return concat(header, asPublic, sealed);
}

/** RFC 8292 の `Authorization` の値。送り先の origin を aud にした、ES256 の JWT と公開鍵。 */
export async function vapidAuthorization(endpoint: string, keys: VapidKeys, now: number): Promise<string> {
  const header = toBase64Url(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + JWT_SECONDS, sub: keys.subject };
  const unsigned = `${header}.${toBase64Url(encoder.encode(JSON.stringify(claims)))}`;
  const key = await crypto.subtle.importKey(
    "jwk",
    jwkOf(fromBase64Url(keys.publicKey), keys.privateKey),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  // WebCrypto の ECDSA の署名は r と s をつないだ 64 バイトで、JWT の ES256 と同じ形。
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(unsigned)));
  return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${keys.publicKey}`;
}

/**
 * 通知を 1 つ送る。`topic` が同じ通知は、端末に届く前なら push サービスが新しいものに置き換える。
 * 404 と 410 は、送り先がもうないという答え。ほかの失敗は、次の時刻にまた送る。
 */
export async function sendPush(
  target: PushSubscription,
  payload: unknown,
  keys: VapidKeys,
  now: number,
  options: { readonly topic?: string; readonly fetch?: typeof fetch } = {},
): Promise<PushResult> {
  const body = await encryptPayload(encoder.encode(JSON.stringify(payload)), target);
  const headers: Record<string, string> = {
    Authorization: await vapidAuthorization(target.endpoint, keys, now),
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    TTL: String(TTL_SECONDS),
    Urgency: "normal",
  };
  if (options.topic !== undefined) headers.Topic = options.topic;
  try {
    const response = await (options.fetch ?? fetch)(target.endpoint, { method: "POST", headers, body });
    await response.body?.cancel();
    if (response.ok) return { kind: "sent" };
    if (response.status === 404 || response.status === 410) return { kind: "gone" };
    return { kind: "failed", status: response.status };
  } catch {
    return { kind: "failed", status: null };
  }
}

/** 送り先にしてよい push サービス。端末のブラウザが選ぶものだけで、ほかの URL には送らない。 */
const PUSH_HOSTS = ["push.apple.com", "fcm.googleapis.com", "push.services.mozilla.com", "notify.windows.com"];
const MAX_ENDPOINT = 1024;

/** 送り先の URL を確かめる。https で、決めた push サービスのものだけを受ける。 */
export function parseEndpoint(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length > MAX_ENDPOINT || !URL.canParse(value)) {
    throw new InvalidInput(`Write ${path} as a URL of up to ${MAX_ENDPOINT} characters`);
  }
  const url = new URL(value);
  const known = PUSH_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
  if (url.protocol !== "https:" || !known || url.username !== "" || url.password !== "" || url.port !== "") {
    throw new InvalidInput(`Set ${path} to an https URL of a known push service`);
  }
  return value;
}

/** `PushSubscription.toJSON()` の形を確かめて型に直す。鍵は、長さと形まで見る。 */
export function parseSubscription(value: unknown): PushSubscription {
  const { endpoint, keys } = readRecord(value, "the subscription");
  const { p256dh, auth } = readRecord(keys, "keys");
  const p256dhBytes = typeof p256dh === "string" && /^[A-Za-z0-9_-]{87}$/.test(p256dh) ? fromBase64Url(p256dh) : null;
  if (p256dhBytes === null || p256dhBytes.length !== 65 || p256dhBytes[0] !== 4) {
    throw new InvalidInput("Set keys.p256dh to the uncompressed P-256 public key in base64url");
  }
  if (typeof auth !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(auth)) throw new InvalidInput("Set keys.auth to 16 bytes in base64url");
  return { endpoint: parseEndpoint(endpoint, "endpoint"), p256dh: p256dh as string, auth };
}
