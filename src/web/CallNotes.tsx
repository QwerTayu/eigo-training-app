import { useEffect, useMemo, useState } from "preact/hooks";
import { type CallPhrase, MAX_CALL_CARDS, MAX_CALL_NOTES, parseCallNotes } from "../domain/call-notes.ts";
import { MAX_AMOUNT, type PracticeItem } from "../domain/menu.ts";
import type { TodayView } from "../domain/today.ts";
import { FAILURE_TEXT, failureOf, fetchToday, sendCallNotes } from "./api.ts";
import { shortDate } from "./recording-screen.ts";

/** 前に付けた練習。その端末のブラウザに覚え、次に貼ったときに選んでおく。 */
const ITEM_KEY = "call-notes-item";

interface Pick {
  readonly ja: string;
  readonly chosen: boolean;
}

type Sent = { readonly kind: "idle" } | { readonly kind: "sending" } | { readonly kind: "done" | "failed"; readonly text: string };

/**
 * 英会話の通話のあとに届くまとめの Markdown を貼り、練習の記録 1 件と、選んだ表現のカードにする。
 * 記録は今日の分で、毎週の練習なら 1 回、毎日の練習なら通話の分。カードは日本語の面を書き直してから足せる。
 */
export function CallNotes({ onLogged }: { onLogged: () => void }) {
  const [text, setText] = useState("");
  const [today, setToday] = useState<TodayView | null>(null);
  const [itemId, setItemId] = useState<string | null>(() => remembered());
  const [minutes, setMinutes] = useState("");
  const [picks, setPicks] = useState<readonly Pick[]>([]);
  const [sent, setSent] = useState<Sent>({ kind: "idle" });
  const notes = useMemo(() => parseCallNotes(text), [text]);
  const found = notes.sessions.length > 0;
  const total = notes.sessions.reduce((sum, { minutes }) => sum + (minutes ?? 0), 0);

  // 貼ったら、練習の一覧と今日の日を読み、表現の選びと分を md から入れ直す。
  useEffect(() => {
    if (!found) return;
    setPicks(notes.phrases.map(({ ja, suggested }) => ({ ja, chosen: suggested })));
    setMinutes(total > 0 ? String(Math.min(total, MAX_AMOUNT)) : "");
    if (today === null) fetchToday().then(setToday, () => undefined);
  }, [notes]);

  const items: readonly PracticeItem[] = today === null ? [] : [...today.weekly.map(({ item }) => item), ...today.daily.map(({ item }) => item)];
  const item = items.find(({ id }) => id === itemId) ?? items[0];
  const amount = Number(minutes);
  const minutesOk = item?.cadence === "weekly" || (Number.isInteger(amount) && amount >= 1 && amount <= MAX_AMOUNT);
  const chosen = notes.phrases.flatMap((phrase, i) => (picks[i]?.chosen ? [{ phrase, ja: picks[i].ja.trim() }] : []));
  const missing = chosen.find(({ ja }) => ja === "");
  const tooMany = chosen.length > MAX_CALL_CARDS;
  const ready = item !== undefined && minutesOk && missing === undefined && !tooMany && sent.kind !== "sending";
  const days = [...new Set(notes.sessions.flatMap(({ day }) => (day === null ? [] : [day])))];

  const submit = async () => {
    if (!ready || item === undefined) return;
    setSent({ kind: "sending" });
    try {
      const result = await sendCallNotes(
        item.id,
        item.cadence === "weekly" ? Math.max(1, Math.min(total, MAX_AMOUNT)) : amount,
        chosen.map(({ phrase, ja }) => ({ ja, en: phrase.en })),
      );
      remember(item.id);
      setText("");
      setPicks([]);
      setSent({ kind: "done", text: resultText(item, amount, result.added, result.skipped) });
      onLogged();
    } catch (error) {
      setSent({ kind: "failed", text: FAILURE_TEXT[failureOf(error)] });
    }
  };

  return (
    <details class="chart-card call-notes" open={sent.kind === "done" || undefined}>
      <summary>
        <h2>通話のまとめを貼る</h2>
        <span>記録とカードにする</span>
      </summary>
      <div class="call-body">
        <div class="field">
          <label class="field-label" for="call-notes-text">
            まとめの Markdown
          </label>
          <textarea
            id="call-notes-text"
            class="text area"
            rows={4}
            maxLength={MAX_CALL_NOTES}
            placeholder="# 英語練習まとめ（2026-01-05 通話・約30分）"
            value={text}
            onInput={(event) => {
              setText(event.currentTarget.value);
              setSent({ kind: "idle" });
            }}
          />
        </div>
        {text.trim() !== "" && !found && (
          <p class="hint">「# 英語練習まとめ（2026-01-05 通話・約30分）」の形の見出しが見つからない。まとめ全体を貼る。</p>
        )}
        {found && (
          <>
            <p class="call-session">
              {sessionText(days.map(shortDate), notes.sessions.length, total)}
              {today !== null && days.some((day) => day !== today.today) && <span>記録は今日（{shortDate(today.today)}）の分として付ける。</span>}
            </p>
            {items.length > 0 && (
              <div class="field">
                <label class="field-label" for="call-notes-item">
                  付ける練習
                </label>
                <select id="call-notes-item" class="select" value={item?.id} onChange={(event) => setItemId(event.currentTarget.value)}>
                  {items.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}（{option.cadence === "weekly" ? "毎週" : "毎日"}）
                    </option>
                  ))}
                </select>
              </div>
            )}
            {item?.cadence === "daily" && (
              <div class="field">
                <label class="field-label" for="call-notes-minutes">
                  やった分数
                </label>
                <input
                  id="call-notes-minutes"
                  class="text"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={3}
                  value={minutes}
                  onInput={(event) => setMinutes(event.currentTarget.value)}
                />
              </div>
            )}
            {item?.cadence === "weekly" && <p class="hint">毎週の練習なので、1 回として数える。</p>}
            {notes.phrases.length > 0 && (
              <fieldset class="call-phrases">
                <legend class="field-label">カードにする表現</legend>
                <ul>
                  {notes.phrases.map((phrase, i) => (
                    <PhraseRow
                      key={phrase.en}
                      index={i}
                      phrase={phrase}
                      pick={picks[i] ?? { ja: phrase.ja, chosen: false }}
                      onChange={(pick) => setPicks(picks.map((old, j) => (j === i ? pick : old)))}
                    />
                  ))}
                </ul>
              </fieldset>
            )}
            {missing !== undefined && <p class="problem">「{missing.phrase.en}」の日本語を書く。</p>}
            {tooMany && <p class="problem">1 回で足せるカードは {MAX_CALL_CARDS} 枚まで。</p>}
            {!minutesOk && <p class="problem">やった分数を 1 から {MAX_AMOUNT} で書く。</p>}
            <button type="button" class="next stock" disabled={!ready} onClick={() => void submit()}>
              {chosen.length > 0 ? `記録して、カードを ${chosen.length} 枚足す` : "記録する"}
            </button>
          </>
        )}
        <p class="call-result" role="status">
          {(sent.kind === "done" || sent.kind === "failed") && sent.text}
        </p>
      </div>
    </details>
  );
}

function PhraseRow({ index, phrase, pick, onChange }: { index: number; phrase: CallPhrase; pick: Pick; onChange: (pick: Pick) => void }) {
  const id = `call-phrase-${index}`;
  // 「」の訳は日本語の欄に入れたので、添え書きには後ろの説明だけを出す。
  const rest = phrase.note.replace(/^「[^」]*」[。.]?\s*/, "");
  return (
    <li class="call-phrase" data-chosen={String(pick.chosen)}>
      <label class="call-pick" for={id}>
        <input id={id} type="checkbox" checked={pick.chosen} onChange={(event) => onChange({ ...pick, chosen: event.currentTarget.checked })} />
        <span lang="en">{phrase.en}</span>
      </label>
      {pick.chosen && (
        <input
          class="text"
          type="text"
          aria-label={`「${phrase.en}」の日本語`}
          placeholder="日本語の面"
          value={pick.ja}
          onInput={(event) => onChange({ ...pick, ja: event.currentTarget.value })}
        />
      )}
      {rest !== "" && <p class="call-note">{rest}</p>}
    </li>
  );
}

function sessionText(days: readonly string[], sessions: number, total: number): string {
  const when = days.length === 0 ? "日付のない" : days.join("・");
  const count = sessions > 1 ? `${sessions} 回の通話` : "通話";
  return `${when}の${count}${total > 0 ? `・${total} 分` : ""}。`;
}

function resultText(item: PracticeItem, minutes: number, added: number, skipped: number): string {
  const logged = item.cadence === "weekly" ? `${item.label}を 1 回記録した` : `${item.label} ${minutes} 分を記録した`;
  const cards = added > 0 ? `。カードを ${added} 枚足した` : "";
  const dupes = skipped > 0 ? `（${skipped} 枚はもうあった）` : "";
  return `${logged}${cards}${dupes}。`;
}

function remembered(): string | null {
  try {
    return localStorage.getItem(ITEM_KEY);
  } catch {
    return null;
  }
}

function remember(itemId: string): void {
  try {
    localStorage.setItem(ITEM_KEY, itemId);
  } catch {
    // 覚えられなくても、次は一覧の初めを選ぶだけ。
  }
}
