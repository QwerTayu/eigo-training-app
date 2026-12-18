import { useEffect, useMemo, useState } from "preact/hooks";
import { type CallPhrase, MAX_CALL_CARDS, MAX_CALL_ITEMS, MAX_CALL_NOTES, parseCallNotes } from "../domain/call-notes.ts";
import { MAX_AMOUNT, type PracticeItem } from "../domain/menu.ts";
import type { TodayView } from "../domain/today.ts";
import { FAILURE_TEXT, failureOf, fetchToday, sendCallNotes } from "./api.ts";
import { shortDate } from "./recording-screen.ts";

/** 前に付けた練習。その端末のブラウザに覚え、次に貼ったときに選んでおく。 */
const ITEMS_KEY = "call-notes-items";

interface Pick {
  readonly ja: string;
  readonly chosen: boolean;
}

type Sent = { readonly kind: "idle" } | { readonly kind: "sending" } | { readonly kind: "done" | "failed"; readonly text: string };

interface Props {
  /** 記録とカードを書けた。知らせの文と、新しい今日の値を渡す。 */
  readonly onLogged: (text: string, today: TodayView) => void;
  /**
   * 練習のシートの中に置くときの、その練習の id。初めから選んでおく。
   * なければ記録の画面に置く形で、たたんで出し、通話のまとめを結び付けた練習を選んでおく。
   */
  readonly itemId?: string;
}

/**
 * 英会話の通話のあとに届くまとめの Markdown を貼り、練習の記録と、選んだ表現のカードにする。
 * 記録は今日の分で、選んだ練習ごとに 1 件（毎日の練習なら通話の分、毎週の練習なら 1 回）。2 つまで選べる。
 * カードは日本語の面を書き直してから足せる。
 */
export function CallNotes({ onLogged, itemId }: Props) {
  const inSheet = itemId !== undefined;
  const [text, setText] = useState("");
  const [today, setToday] = useState<TodayView | null>(null);
  const [itemIds, setItemIds] = useState<readonly string[] | null>(null);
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

  const items: readonly PracticeItem[] = today === null ? [] : [...today.daily.map(({ item }) => item), ...today.weekly.map(({ item }) => item)];
  const chosenIds = itemIds ?? firstChoice(items, itemId);
  const chosenItems = items.filter(({ id }) => chosenIds.includes(id));
  const needsMinutes = chosenItems.some(({ cadence }) => cadence === "daily");
  const amount = Number(minutes);
  const minutesOk = !needsMinutes || (Number.isInteger(amount) && amount >= 1 && amount <= MAX_AMOUNT);
  const chosen = notes.phrases.flatMap((phrase, i) => (picks[i]?.chosen ? [{ phrase, ja: picks[i].ja.trim() }] : []));
  const missing = chosen.find(({ ja }) => ja === "");
  const tooMany = chosen.length > MAX_CALL_CARDS;
  const ready = chosenItems.length > 0 && minutesOk && missing === undefined && !tooMany && sent.kind !== "sending";
  const days = [...new Set(notes.sessions.flatMap(({ day }) => (day === null ? [] : [day])))];

  const toggle = (id: string, on: boolean) => setItemIds(on ? [...chosenIds, id] : chosenIds.filter((other) => other !== id));

  const submit = async () => {
    if (!ready) return;
    setSent({ kind: "sending" });
    try {
      const result = await sendCallNotes(
        chosenItems.map(({ id }) => id),
        needsMinutes ? amount : Math.max(1, Math.min(total, MAX_AMOUNT)),
        chosen.map(({ phrase, ja }) => ({ ja, en: phrase.en })),
      );
      remember(chosenItems.map(({ id }) => id));
      const done = resultText(chosenItems, amount, result.added, result.skipped);
      setText("");
      setPicks([]);
      setItemIds(null);
      setSent({ kind: "done", text: done });
      onLogged(done, result.today);
    } catch (error) {
      setSent({ kind: "failed", text: FAILURE_TEXT[failureOf(error)] });
    }
  };

  const body = (
    <div class="call-body">
      <div class="field">
        <label class="field-label" for="call-notes-text">
          まとめの Markdown
        </label>
        <textarea
          id="call-notes-text"
          class="text area"
          rows={inSheet ? 3 : 4}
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
            <fieldset class="call-items">
              <legend class="field-label">付ける練習（{MAX_CALL_ITEMS} つまで）</legend>
              <ul>
                {items.map((option) => {
                  const on = chosenIds.includes(option.id);
                  return (
                    <li key={option.id}>
                      <label class="call-pick">
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={!on && chosenIds.length >= MAX_CALL_ITEMS}
                          onChange={(event) => toggle(option.id, event.currentTarget.checked)}
                        />
                        <span>
                          {option.label}
                          <small>{option.cadence === "weekly" ? "毎週・1 回" : "毎日・分"}</small>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </fieldset>
          )}
          {needsMinutes && (
            <div class="field">
              <label class="field-label" for="call-notes-minutes">
                通話の分数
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
          {today !== null && chosenItems.length === 0 && <p class="problem">付ける練習を選ぶ。</p>}
          {missing !== undefined && <p class="problem">「{missing.phrase.en}」の日本語を書く。</p>}
          {tooMany && <p class="problem">1 回で足せるカードは {MAX_CALL_CARDS} 枚まで。</p>}
          {!minutesOk && <p class="problem">通話の分数を 1 から {MAX_AMOUNT} で書く。</p>}
          <button type="button" class="next stock" disabled={!ready} onClick={() => void submit()}>
            {chosen.length > 0 ? `記録して、カードを ${chosen.length} 枚足す` : "記録する"}
          </button>
        </>
      )}
      <p class="call-result" role="status">
        {(sent.kind === "done" || sent.kind === "failed") && sent.text}
      </p>
    </div>
  );

  return inSheet ? (
    <section class="call-notes in-sheet" aria-label="通話のまとめを貼る">
      {body}
    </section>
  ) : (
    <details class="chart-card call-notes" open={sent.kind === "done" || undefined}>
      <summary>
        <h2>通話のまとめを貼る</h2>
        <span>記録とカードにする</span>
      </summary>
      {body}
    </details>
  );
}

/**
 * 初めに選んでおく練習。シートの中なら、その練習。記録の画面なら、通話のまとめを結び付けた練習。
 * 前に付けた毎週の練習があればそれを、なければいちばん上の毎週の練習を足す。
 */
function firstChoice(items: readonly PracticeItem[], itemId: string | undefined): string[] {
  const linked = itemId ?? items.find((item) => item.cadence === "daily" && item.activity === "call")?.id;
  const weekly = items.filter(({ cadence }) => cadence === "weekly").map(({ id }) => id);
  const before = remembered().find((id) => weekly.includes(id)) ?? weekly[0];
  return [linked, before].filter((id): id is string => id !== undefined && items.some((item) => item.id === id));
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

function resultText(items: readonly PracticeItem[], minutes: number, added: number, skipped: number): string {
  const logged = items.map((item) => (item.cadence === "weekly" ? `${item.label} 1 回` : `${item.label} ${minutes} 分`)).join("と");
  const cards = added > 0 ? `。カードを ${added} 枚足した` : "";
  const dupes = skipped > 0 ? `（${skipped} 枚はもうあった）` : "";
  return `${logged}を記録した${cards}${dupes}。`;
}

function remembered(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(ITEMS_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function remember(itemIds: readonly string[]): void {
  try {
    localStorage.setItem(ITEMS_KEY, JSON.stringify(itemIds));
  } catch {
    // 覚えられなくても、次はいちばん上の毎週の練習を選ぶだけ。
  }
}
