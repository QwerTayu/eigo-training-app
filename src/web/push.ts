// この端末で通知を受け取るかどうか。購読そのものはブラウザが持ち、帳面には送り先と鍵だけを渡す。
import { deletePushSubscription, savePushSubscription } from "./api.ts";

/**
 * この端末の通知の状態。
 * - unsupported: このブラウザは通知を受け取れない。
 * - notInstalled: iPhone の Safari で開いている。ホーム画面に追加して、そこから開くと受け取れる。
 * - denied: 通知を許していない。設定のアプリで許す。
 * - off: 受け取っていない。
 * - on: 受け取っている。
 */
export type PushState =
  | { readonly kind: "unsupported" | "notInstalled" | "denied" | "off" }
  | { readonly kind: "on"; readonly subscription: PushSubscription };

/** 押したのに受け取れるようにならなかったわけ。 */
export class PushRefused extends Error {
  override readonly name = "PushRefused";
}

function standalone(): boolean {
  return matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
}

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const base64 = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** 購読が、今の送り主の公開鍵で作ったものか。鍵を作り直すと、前の購読には届かない。 */
function madeWith(subscription: PushSubscription, publicKey: string): boolean {
  const key = subscription.options.applicationServerKey;
  if (key === null) return false;
  const have = new Uint8Array(key);
  const want = fromBase64Url(publicKey);
  return have.length === want.length && have.every((byte, i) => byte === want[i]);
}

/**
 * 今の状態を読む。前の送り主の鍵で作った購読は捨てて off にする。
 * 受け取っていれば、帳面にも送り先を送り直す（帳面から消えていても、また届くように）。
 */
export async function readPushState(publicKey: string): Promise<PushState> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return { kind: isIos() && !standalone() ? "notInstalled" : "unsupported" };
  }
  if (Notification.permission === "denied") return { kind: "denied" };
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription === null) return { kind: "off" };
  if (!madeWith(subscription, publicKey)) {
    await subscription.unsubscribe();
    return { kind: "off" };
  }
  await savePushSubscription(subscription.toJSON());
  return { kind: "on", subscription };
}

/** 通知を許すか聞き、許されたら購読して、帳面に送り先を渡す。 */
export async function startPush(publicKey: string): Promise<PushState> {
  const permission = await Notification.requestPermission();
  if (permission === "denied") return { kind: "denied" };
  if (permission !== "granted") throw new PushRefused("Notifications were not allowed");
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64Url(publicKey) });
  await savePushSubscription(subscription.toJSON());
  return { kind: "on", subscription };
}

/** 帳面から送り先を外してから、購読をやめる。 */
export async function stopPush(subscription: PushSubscription): Promise<PushState> {
  await deletePushSubscription(subscription.endpoint);
  await subscription.unsubscribe();
  return { kind: "off" };
}
