import { useEffect, useRef, useState } from "preact/hooks";
import { type AgainReason, englishWords, missedPhrases } from "../domain/again-reasons.ts";
import { MISTAKE_CATEGORIES } from "../domain/mistakes.ts";

type Step = "reasons" | "words" | "grammar";

const TITLES: Readonly<Record<Step, string>> = {
  reasons: "もう一度のわけ",
  words: "出なかった語を選ぶ",
  grammar: "間違えた文法",
};

/**
 * もう一度を押したあとに、答えのボタンの場所に出す、わけを選ぶ欄。わけを 1 つ選ぶか、飛ばすと答えを送る。
 * 単語・言い回しは、見本の英文の語の札から出なかったものを選んで「次へ」、文法は間違いの種類を 1 つ選ぶ。
 */
export function WhyAgain({ en, onReason }: { en: string; onReason: (reason: AgainReason | null) => void }) {
  const [step, setStep] = useState<Step>("reasons");
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const first = useRef<HTMLButtonElement>(null);
  const words = englishWords(en);

  // 欄を開いたときと、欄の中で進んだり戻ったりしたときは、その欄の最初のボタンへフォーカスを移す。
  useEffect(() => first.current?.focus({ preventScroll: true }), [step]);

  const toggle = (i: number) =>
    setChosen((current) => {
      const next = new Set(current);
      if (!next.delete(i)) next.add(i);
      return next;
    });
  // 上の帯の「戻る」と分けるため、わけを選ぶところへ戻るボタンは「選び直す」と書く。
  const back = (
    <button type="button" class="text-button" onClick={() => setStep("reasons")}>
      選び直す
    </button>
  );

  return (
    <section class="why" aria-labelledby="why-title">
      <div class="why-head">
        <h2 id="why-title">{TITLES[step]}</h2>
        {step === "reasons" ? (
          <button type="button" class="text-button" onClick={() => onReason(null)}>
            飛ばす
          </button>
        ) : (
          back
        )}
      </div>
      {step === "reasons" && (
        <div class="why-reasons">
          <button type="button" class="answer stock" ref={first} onClick={() => setStep("words")}>
            単語・言い回しが出なかった
          </button>
          <button type="button" class="answer stock" onClick={() => setStep("grammar")}>
            文法を間違えた
          </button>
          <button type="button" class="answer stock" onClick={() => onReason({ kind: "slow" })}>
            詰まった
          </button>
        </div>
      )}
      {step === "words" && (
        <>
          <div class="why-words" role="group" aria-labelledby="why-title" lang="en">
            {words.map((word, i) => (
              <button type="button" key={i} class="word" aria-pressed={chosen.has(i)} ref={i === 0 ? first : null} onClick={() => toggle(i)}>
                {word}
              </button>
            ))}
          </div>
          <button type="button" class="next stock" onClick={() => onReason({ kind: "words", missed: missedPhrases(words, chosen) })}>
            次へ
          </button>
        </>
      )}
      {step === "grammar" && (
        <div class="chips why-kinds" role="group" aria-labelledby="why-title">
          {MISTAKE_CATEGORIES.map(({ id, name }, i) => (
            <button type="button" key={id} class="chip" ref={i === 0 ? first : null} onClick={() => onReason({ kind: "grammar", category: id })}>
              {name}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
