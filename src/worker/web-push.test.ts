import { describe, expect, test } from "vitest";
import { InvalidInput } from "../domain/parse.ts";
import { encryptPayload, fromBase64Url, type Jwk, type KeyPair, parseSubscription, sendPush, toBase64Url, vapidAuthorization } from "./web-push.ts";

// RFC 8291 の付録 A の値。
const RFC = {
  plaintext: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  asPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  header: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  ciphertext: "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
};

/** 試しの送り主の鍵。テストの中で作る。 */
async function vapidKeys() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as Jwk;
  const publicKey = toBase64Url(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer));
  return { keys: { publicKey, privateKey: jwk.d ?? "", subject: "https://example.com" }, verifier: pair.publicKey };
}

describe("encryptPayload", () => {
  test("RFC 8291 の付録 A の鍵と salt で包むと、付録の見出しと暗号文になる", async () => {
    const body = await encryptPayload(
      fromBase64Url(RFC.plaintext),
      { p256dh: RFC.uaPublic, auth: RFC.auth },
      { privateKey: RFC.asPrivate, publicKey: RFC.asPublic, salt: fromBase64Url(RFC.salt) },
    );
    // 見出しは 86 バイトで 3 の倍数でないので、base64url のままつながず、バイトで比べる。
    expect(toBase64Url(body.slice(0, 86))).toBe(RFC.header);
    expect(toBase64Url(body.slice(86))).toBe(RFC.ciphertext);
  });

  test("大きすぎる本文は包まない", async () => {
    await expect(encryptPayload(new Uint8Array(3001), { p256dh: RFC.uaPublic, auth: RFC.auth })).rejects.toThrow();
  });
});

describe("vapidAuthorization", () => {
  test("送り先の origin を aud にした ES256 の JWT を作り、送り主の公開鍵で確かめられる", async () => {
    const { keys, verifier } = await vapidKeys();
    const now = Date.UTC(2026, 11, 14);
    const value = await vapidAuthorization("https://web.push.apple.com/abc?x=1", keys, now);
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(value);
    expect(match).not.toBeNull();
    const [, header, claims, signature, k] = match as unknown as string[];
    expect(k).toBe(keys.publicKey);
    expect(JSON.parse(new TextDecoder().decode(fromBase64Url(header ?? "")))).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(new TextDecoder().decode(fromBase64Url(claims ?? "")))).toEqual({
      aud: "https://web.push.apple.com",
      exp: now / 1000 + 12 * 3600,
      sub: "https://example.com",
    });
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      verifier,
      fromBase64Url(signature ?? ""),
      new TextEncoder().encode(`${header}.${claims}`),
    );
    expect(valid).toBe(true);
  });
});

describe("sendPush", () => {
  const target = { endpoint: "https://web.push.apple.com/abc", p256dh: RFC.uaPublic, auth: RFC.auth };

  test("包んだ本文を、見出しを付けて送り先に POST する", async () => {
    const { keys } = await vapidKeys();
    const sent: Request[] = [];
    const result = await sendPush(target, { title: "t" }, keys, Date.now(), {
      topic: "reminder",
      fetch: async (input, init) => {
        sent.push(new Request(input, init));
        return new Response(null, { status: 201 });
      },
    });
    expect(result).toEqual({ kind: "sent" });
    const [request] = sent;
    expect(request?.url).toBe(target.endpoint);
    expect(request?.method).toBe("POST");
    expect(request?.headers.get("Content-Encoding")).toBe("aes128gcm");
    expect(request?.headers.get("TTL")).toBe("3600");
    expect(request?.headers.get("Topic")).toBe("reminder");
    expect(request?.headers.get("Authorization")).toMatch(/^vapid t=.+, k=/);
    // 見出し 86 バイト、本文 13 バイトと区切り、AES-GCM の 16 バイト。
    expect((await request?.arrayBuffer())?.byteLength).toBe(86 + 13 + 1 + 16);
  });

  test("404 と 410 は送り先がないとし、ほかの失敗とつながらないときは失敗とする", async () => {
    const { keys } = await vapidKeys();
    const answer = (status: number) => async () => new Response(null, { status });
    expect(await sendPush(target, {}, keys, Date.now(), { fetch: answer(410) })).toEqual({ kind: "gone" });
    expect(await sendPush(target, {}, keys, Date.now(), { fetch: answer(404) })).toEqual({ kind: "gone" });
    expect(await sendPush(target, {}, keys, Date.now(), { fetch: answer(429) })).toEqual({ kind: "failed", status: 429 });
    const broken = async () => {
      throw new Error("offline");
    };
    expect(await sendPush(target, {}, keys, Date.now(), { fetch: broken })).toEqual({ kind: "failed", status: null });
  });
});

describe("parseSubscription", () => {
  const good = { endpoint: "https://web.push.apple.com/QGuQyavXutnMH", keys: { p256dh: RFC.uaPublic, auth: RFC.auth } };

  test("決めた push サービスの https の送り先と、形の合った鍵を受ける", () => {
    expect(parseSubscription(good)).toEqual({ endpoint: good.endpoint, p256dh: RFC.uaPublic, auth: RFC.auth });
    expect(parseSubscription({ ...good, endpoint: "https://fcm.googleapis.com/fcm/send/abc" }).endpoint).toBe("https://fcm.googleapis.com/fcm/send/abc");
  });

  test("ほかの送り先、http、利用者名や番号付きの送り先、形の違う鍵は断る", () => {
    const bad = [
      { ...good, endpoint: "https://example.com/push" },
      { ...good, endpoint: "https://push.apple.com.example.com/x" },
      { ...good, endpoint: "http://web.push.apple.com/x" },
      { ...good, endpoint: "https://user@web.push.apple.com/x" },
      { ...good, endpoint: "https://web.push.apple.com:8443/x" },
      { ...good, keys: { p256dh: RFC.uaPublic.slice(1), auth: RFC.auth } },
      { ...good, keys: { p256dh: `A${RFC.uaPublic.slice(1)}`, auth: RFC.auth } },
      { ...good, keys: { p256dh: RFC.uaPublic, auth: "short" } },
      { endpoint: good.endpoint },
    ];
    for (const value of bad) expect(() => parseSubscription(value), JSON.stringify(value)).toThrow(InvalidInput);
  });
});
