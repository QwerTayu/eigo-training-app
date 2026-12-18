import { useEffect, useRef, useState } from "preact/hooks";
import { GRAMMAR_DAYS, MAX_PART_NAME, MAX_PARTS } from "../domain/book.ts";
import { GRAMMAR, grammarOf, isGrammarId } from "../domain/grammar.ts";
import { LEVEL_INFO } from "../domain/level.ts";
import { type Activity, MAX_ITEMS, MAX_LABEL, MAX_STEPS, type Menu } from "../domain/menu.ts";
import { InvalidInput } from "../domain/parse.ts";
import {
  MAX_CHANNEL,
  MAX_CHANNELS,
  MAX_INTEREST,
  MAX_INTERESTS,
  MAX_PICTURE_SCENE,
  MAX_PICTURE_SCENES,
  MAX_SCENE,
  MAX_SCENES,
  MAX_TERMS,
  MAX_TERMS_LENGTH,
  MAX_TOPIC,
  MAX_TOPICS,
  JAPANESE,
  parseSettings,
  type Settings,
  type Topic,
} from "../domain/settings.ts";
import { MAX_REMINDERS, parseReminderTimes } from "../domain/reminders.ts";
import { FAILURE_TEXT, type Failure, failureOf, fetchMenu, fetchPushKey, fetchSettings, resetRecords, saveMenu, saveSettings, sendTestPush } from "./api.ts";
import { ArrowIcon, ChevronIcon } from "./icons.tsx";
import { type PushState, readPushState, startPush, stopPush } from "./push.ts";
import {
  type ItemDraft,
  type ItemField,
  linesOf,
  linesProblem,
  link,
  type MenuDraft,
  menuDraft,
  menuOf,
  menuProblems,
  move,
  newId,
  newItem,
  newPart,
  type PartDraft,
  type ReminderDraft,
  reminderDrafts,
  reminderProblems,
  removeItem,
  type RowProblems,
  sceneProblems,
  setCadence,
  termsLength,
  termsProblem,
  topicProblems,
} from "./settings-form.ts";

type Load =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly settings: Settings; readonly menu: Menu }
  | { readonly kind: "failed"; readonly failure: Failure };

type Notify = (text: string) => void;

const NOTICE_MS = 6000;

const ACTIVITY_NAME: Readonly<Record<Activity, string>> = { cards: "カードの画面", recording: "録音の画面", call: "通話のまとめ" };
const ACTIVITIES = Object.keys(ACTIVITY_NAME) as Activity[];

/** 保存していない書きかけ。ほかの画面に移って戻っても残す。アプリを読み込み直すと消える。 */
const kept = new Map<string, unknown>();

/**
 * 設定の画面。録音のお題・練習のメニュー・カードの場面・LLM を、欄ごとに書き換えて保存する。
 * 欄ごとに送るので、ある欄を保存しても、ほかの欄の書きかけは送らない。
 */
export function SettingsScreen() {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([fetchSettings(), fetchMenu()]).then(
      ([settings, menu]) => setLoad({ kind: "ready", settings, menu }),
      (error: unknown) => setLoad({ kind: "failed", failure: failureOf(error) }),
    );
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const onSettings = (settings: Settings) => setLoad((now) => (now.kind === "ready" ? { ...now, settings } : now));
  const onMenu = (menu: Menu) => setLoad((now) => (now.kind === "ready" ? { ...now, menu } : now));

  return (
    <>
      <main class="screen settings" aria-busy={load.kind === "loading"}>
        <header class="card-bar">
          <a class="back" href="#today">
            戻る
          </a>
        </header>
        <h1>設定</h1>
        {load.kind === "ready" && (
          <>
            <TopicsSection settings={load.settings} onSaved={onSettings} notify={setNotice} />
            <PictureScenesSection settings={load.settings} onSaved={onSettings} notify={setNotice} />
            <TermsSection settings={load.settings} onSaved={onSettings} notify={setNotice} />
            <MenuSection menu={load.menu} onSaved={onMenu} notify={setNotice} />
            <RemindersSection settings={load.settings} onSaved={onSettings} notify={setNotice} />
            <MaterialsSection settings={load.settings} onSaved={onSettings} notify={setNotice} />
            <CardsSection settings={load.settings} onSaved={onSettings} notify={setNotice} />
            <ProviderSection settings={load.settings} onSaved={onSettings} notify={setNotice} />
            <RecordsSection notify={setNotice} />
          </>
        )}
        {load.kind === "failed" && (
          <div class="message">
            <p>{FAILURE_TEXT[load.failure]}</p>
            <button type="button" class="plain stock" onClick={() => location.reload()}>
              読み込み直す
            </button>
          </div>
        )}
      </main>
      <div role="status">
        {notice && (
          <div class="toast" key={notice}>
            <span>{notice}</span>
          </div>
        )}
      </div>
    </>
  );
}

interface SettingsProps {
  readonly settings: Settings;
  readonly onSaved: (settings: Settings) => void;
  readonly notify: Notify;
}

/** 欄 1 つの書きかけと、その保存。`saved` は帳面の値を、書きかけと同じ形にしたもの。違えば、まだ保存していない。 */
interface Form<T> {
  readonly draft: T;
  readonly setDraft: (draft: T) => void;
  readonly dirty: boolean;
  /** 保存しようとしてからは、直すところを入力欄の下に出す。 */
  readonly checked: boolean;
  readonly saving: boolean;
  readonly reset: () => void;
  /** 直すところ（入力欄の id）があれば、そこを開いてフォーカスし、送らない。なければ `persist` で送り、届いた値を書きかけにする。 */
  readonly save: (problemAt: string | null, persist: () => Promise<T>, what: string) => void;
}

function useForm<T>(name: string, saved: T, notify: Notify): Form<T> {
  const [draft, setDraft] = useState<T>(() => (kept.has(name) ? (kept.get(name) as T) : saved));
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  useEffect(() => {
    if (dirty) kept.set(name, draft);
    else kept.delete(name);
  }, [draft, dirty]);

  const save = async (problemAt: string | null, persist: () => Promise<T>, what: string) => {
    if (saving || !dirty) return;
    setChecked(true);
    if (problemAt !== null) return reveal(problemAt);
    setSaving(true);
    try {
      setDraft(await persist());
      setChecked(false);
      notify(`${what}を保存した`);
    } catch (error) {
      notify(`${what}を保存できなかった。${error instanceof InvalidInput ? "形が違う" : FAILURE_TEXT[failureOf(error)]}`);
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    setDraft(saved);
    setChecked(false);
  };

  return { draft, setDraft, dirty, checked, saving, reset, save: (...args) => void save(...args) };
}

/** 設定のうちいくつかの欄を送る。`PUT /api/settings` は丸ごと入れ替えるので、送る直前に帳面の設定を読み、ほかの欄はそのまま送る。 */
async function saveSlices(part: Partial<Settings>, onSaved: (settings: Settings) => void): Promise<Settings> {
  const latest = await fetchSettings();
  const next = await saveSettings(parseSettings({ ...latest, ...part }));
  onSaved(next);
  return next;
}

/** 設定のうち 1 つの欄を送る。 */
async function saveSlice<K extends "topics" | "terms" | "scenes" | "provider" | "reminders" | "pictureScenes">(key: K, value: Settings[K], onSaved: (settings: Settings) => void) {
  return (await saveSlices({ [key]: value }, onSaved))[key];
}

/** 直すところのうち、画面でいちばん上の入力欄の id。id は `<prefix>-<行>-<欄>`。 */
function firstProblem(prefix: string, problems: RowProblems<string>): string | null {
  for (const [row, fields] of problems) {
    const [field] = Object.keys(fields);
    if (field !== undefined) return `${prefix}-${row}-${field}`;
  }
  return null;
}

/** 直すところを見せる。閉じた練習の中なら開く。 */
function reveal(id: string) {
  const field = document.getElementById(id);
  field?.closest("details")?.setAttribute("open", "");
  field?.focus();
}

/** 描き終えてから、その id のものにフォーカスを移す。 */
function focusSoon(id: string) {
  requestAnimationFrame(() => document.getElementById(id)?.focus());
}

function TopicsSection({ settings, onSaved, notify }: SettingsProps) {
  const form = useForm("topics", settings.topics, notify);
  const topics = form.draft;
  const problems = topicProblems(topics);
  const shown: RowProblems<"title"> = form.checked ? problems : new Map();
  const full = topics.length >= MAX_TOPICS;
  const set = (i: number, topic: Topic) => form.setDraft(topics.with(i, topic));

  const add = () => {
    if (full) return;
    const topic: Topic = { id: newId("topic"), title: "", measured: true, picture: false };
    form.setDraft([...topics, topic]);
    focusSoon(`topic-${topic.id}-title`);
  };

  return (
    <section class="settings-group" aria-labelledby="topics-title">
      <h2 id="topics-title">録音のお題</h2>
      <p class="hint">
        測る録音のお題は、毎回同じ条件で録り、記録の画面で回ごとに比べる。絵のお題は、録るたびに別の絵を見せ、見えるものを説明する。名前を変えても同じお題のまま前の録音と比べるので、別のお題にするときは、消して足す。
      </p>
      <ol class="rows">
        {topics.map((topic, i) => (
          <li class="row" key={topic.id}>
            <TextField
              id={`topic-${topic.id}-title`}
              label={`お題 ${i + 1}`}
              hideLabel
              value={topic.title}
              maxLength={MAX_TOPIC}
              problem={shown.get(topic.id)?.title}
              onInput={(title) => set(i, { ...topic, title })}
            />
            <div class="row-line">
            <Segments
              name={`topic-${topic.id}-measured`}
              label="録り方"
              value={topic.picture ? "picture" : topic.measured ? "measured" : "practice"}
              // 3 つを 375px の幅の 1 行に収めるため、測る録音は「測る」と書く。
              options={[
                ["measured", "測る"],
                ["practice", "練習"],
                ["picture", "絵"],
              ]}
              onChange={(mode) => set(i, { ...topic, measured: mode === "measured", picture: mode === "picture" })}
            />
            <RowTools
              id={`topic-${topic.id}`}
              name={topic.title.trim() || `お題 ${i + 1}`}
              index={i}
              count={topics.length}
              consequence="このお題を消す。前の録音は消えず、測る録音は記録の画面に録ったときの名前で残る。"
              onMove={(by) => form.setDraft(move(topics, i, by))}
              onRemove={() => {
                form.setDraft(topics.filter(({ id }) => id !== topic.id));
                focusSoon("topic-add");
              }}
            />
            </div>
          </li>
        ))}
      </ol>
      <button type="button" id="topic-add" class="plain stock add-row" aria-disabled={full} onClick={add}>
        {full ? `お題は ${MAX_TOPICS} まで` : "お題を足す"}
      </button>
      <SaveBar form={form} onSave={() => form.save(firstProblem("topic", problems), () => saveSlice("topics", topics, onSaved), "お題")} />
    </section>
  );
}

/** 絵のお題で描かせる場面。英語で 1 行に 1 つ書く。 */
function PictureScenesSection({ settings, onSaved, notify }: SettingsProps) {
  const form = useForm("pictureScenes", settings.pictureScenes.join("\n"), notify);
  const scenes = linesOf(form.draft);
  const problem =
    scenes.length === 0
      ? "場面を 1 つ以上書く"
      : scenes.some((scene) => JAPANESE.test(scene))
        ? "かなと漢字を使わず、英語で書く"
        : linesProblem(scenes, MAX_PICTURE_SCENES, MAX_PICTURE_SCENE);
  const persist = async () => (await saveSlice("pictureScenes", scenes, onSaved)).join("\n");
  return (
    <section class="settings-group" aria-labelledby="picture-scenes-title">
      <h2 id="picture-scenes-title">絵の場面</h2>
      <p class="hint">絵のお題で描かせる場面を、英語で 1 行に 1 つ書く。いちばん長く描いていない場面から順に描く。</p>
      <TextField
        id="picture-scenes-text"
        label="場面（1 行に 1 つ、英語で）"
        value={form.draft}
        multiline
        rows={6}
        verbatim
        problem={form.checked ? problem : undefined}
        onInput={form.setDraft}
      />
      <p class="hint">
        {scenes.length} / {MAX_PICTURE_SCENES} 行。例: a busy train station platform
      </p>
      <SaveBar form={form} onSave={() => form.save(problem === undefined ? null : "picture-scenes-text", persist, "絵の場面")} />
    </section>
  );
}

/** よく使う固有名詞の欄。1 行に 1 つ書く。書きかけは入力欄の文字のまま持ち、送るときに名前の並びにする。 */
function TermsSection({ settings, onSaved, notify }: SettingsProps) {
  const form = useForm("terms", settings.terms.join("\n"), notify);
  const terms = linesOf(form.draft);
  const problem = termsProblem(terms);
  const persist = async () => (await saveSlice("terms", terms, onSaved)).join("\n");
  return (
    <section class="settings-group" aria-labelledby="terms-title">
      <h2 id="terms-title">よく使う固有名詞</h2>
      <p class="hint">
        自分のプロジェクトや道具の名前を、正しい書き方で 1 行に 1 つ書く。録音とカードの録音を文字にするときの手がかりにし、添削では間違いに数えない。
      </p>
      <TextField
        id="terms-text"
        label="名前（1 行に 1 つ）"
        value={form.draft}
        multiline
        rows={6}
        verbatim
        problem={form.checked ? problem : undefined}
        onInput={form.setDraft}
      />
      <p class="hint">
        {terms.length} / {MAX_TERMS} 個、{termsLength(terms)} / {MAX_TERMS_LENGTH} 文字。文字にする whisper が一度に読める長さに収める。
      </p>
      <SaveBar form={form} onSave={() => form.save(problem === undefined ? null : "terms-text", persist, "固有名詞")} />
    </section>
  );
}

/** 教材の候補を探すときの好み。好きなチャンネルと興味を、それぞれ 1 行に 1 つ書き、一緒に保存する。 */
function MaterialsSection({ settings, onSaved, notify }: SettingsProps) {
  const saved = { channels: settings.channels.join("\n"), interests: settings.interests.join("\n") };
  const form = useForm("materials", saved, notify);
  const channels = linesOf(form.draft.channels);
  const interests = linesOf(form.draft.interests);
  const channelsProblem = linesProblem(channels, MAX_CHANNELS, MAX_CHANNEL);
  const interestsProblem = linesProblem(interests, MAX_INTERESTS, MAX_INTEREST);
  const problemAt = channelsProblem !== undefined ? "channels-text" : interestsProblem !== undefined ? "interests-text" : null;
  const persist = async () => {
    const next = await saveSlices({ channels, interests }, onSaved);
    return { channels: next.channels.join("\n"), interests: next.interests.join("\n") };
  };
  return (
    <section class="settings-group" aria-labelledby="materials-title">
      <h2 id="materials-title">教材の候補</h2>
      <p class="hint">
        教材の URL を付ける練習のシートに、Claude が Web で探した教材の候補を週に 1 回出す。好きなチャンネルと興味を書くと、そこから先に探す。
      </p>
      <TextField
        id="channels-text"
        label="好きなチャンネル（1 行に 1 つ）"
        value={form.draft.channels}
        multiline
        rows={6}
        verbatim
        problem={form.checked ? channelsProblem : undefined}
        onInput={(text) => form.setDraft({ ...form.draft, channels: text })}
      />
      <p class="hint">
        {channels.length} / {MAX_CHANNELS} 行。vlog のチャンネルなら、座って話す回や Q&A の回を探す。
      </p>
      <TextField
        id="interests-text"
        label="興味のある話題（1 行に 1 つ）"
        value={form.draft.interests}
        multiline
        rows={4}
        problem={form.checked ? interestsProblem : undefined}
        onInput={(text) => form.setDraft({ ...form.draft, interests: text })}
      />
      <p class="hint">
        {interests.length} / {MAX_INTERESTS} 行。外してほしいチャンネルや話題も書ける。
      </p>
      <SaveBar form={form} onSave={() => form.save(problemAt, persist, "教材の候補の好み")} />
    </section>
  );
}

function MenuSection({ menu, onSaved, notify }: { menu: Menu; onSaved: (menu: Menu) => void; notify: Notify }) {
  const form = useForm<MenuDraft>("menu", menuDraft(menu), notify);
  const draft = form.draft;
  const problems = menuProblems(draft);
  const shown: RowProblems<ItemField> = form.checked ? problems : new Map();
  const saved = new Set(menu.map(({ id }) => id));
  const full = draft.items.length >= MAX_ITEMS;
  const change = (id: string, patch: Partial<ItemDraft>) =>
    form.setDraft({ ...draft, items: draft.items.map((item) => (item.id === id ? { ...item, ...patch } : item)) });

  const add = () => {
    if (full) return;
    const item = newItem();
    form.setDraft({ ...draft, items: [...draft.items, item] });
    focusSoon(`item-${item.id}-label`);
  };

  const persist = async () => {
    const next = await saveMenu(menuOf(draft));
    onSaved(next);
    return menuDraft(next);
  };

  return (
    <section class="settings-group" aria-labelledby="menu-title">
      <h2 id="menu-title">練習のメニュー</h2>
      <p class="hint">今日の画面に、この順で並ぶ。練習を消しても前の記録は消えず、その日の分数に入ったまま。</p>
      <ol class="rows">
        {draft.items.map((item, i) => {
          const field = (name: string) => `item-${item.id}-${name}`;
          const daily = item.cadence === "daily";
          const itemProblems = shown.get(item.id);
          return (
            <li class="row item-row" key={item.id}>
              <details open={!saved.has(item.id)}>
                <summary>
                  <span class="item-text">
                    <span class="item-label">{item.label.trim() || "名前のない練習"}</span>
                    <span class="item-note">{itemProblems ? "直すところがある" : itemNote(item, draft.links)}</span>
                  </span>
                  <ChevronIcon />
                </summary>
                <div class="item-fields">
                  <TextField
                    id={field("label")}
                    label="名前"
                    value={item.label}
                    maxLength={MAX_LABEL}
                    problem={itemProblems?.label}
                    onInput={(label) => change(item.id, { label })}
                  />
                  <Segments
                    name={field("cadence")}
                    label="数え方"
                    value={item.cadence}
                    options={[
                      ["daily", "毎日、分で"],
                      ["weekly", "毎週、回で"],
                    ]}
                    onChange={(cadence) => form.setDraft(setCadence(draft, item.id, cadence))}
                  />
                  <div class="range">
                    <TextField
                      id={field("min")}
                      label={daily ? "下（分）" : "下（回）"}
                      value={item.min}
                      numeric
                      problem={itemProblems?.min}
                      onInput={(min) => change(item.id, { min })}
                    />
                    <TextField
                      id={field("max")}
                      label={daily ? "上（分、なくてよい）" : "上（回）"}
                      value={item.max}
                      numeric
                      problem={itemProblems?.max}
                      onInput={(max) => change(item.id, { max })}
                    />
                  </div>
                  {daily && (
                    <label class="toggle">
                      <input type="checkbox" checked={item.optional} onChange={(event) => change(item.id, { optional: event.currentTarget.checked })} />
                      <span>任意の練習にする（毎日の目標の分数に入れない）</span>
                    </label>
                  )}
                  <TextField
                    id={field("steps")}
                    label={`すること（1 行に 1 つ、${MAX_STEPS} 行まで。なくてよい）`}
                    value={item.steps}
                    multiline
                    problem={itemProblems?.steps}
                    onInput={(steps) => change(item.id, { steps })}
                  />
                  <label class="toggle">
                    <input
                      type="checkbox"
                      checked={item.takesSource}
                      onChange={(event) => change(item.id, { takesSource: event.currentTarget.checked })}
                    />
                    <span>記録に教材の URL を付ける（今日の画面のシートに、URL とメモの欄を出す）</span>
                  </label>
                  <PartsEditor
                    id={field("parts")}
                    parts={item.parts}
                    problem={itemProblems?.parts}
                    onChange={(parts) => change(item.id, { parts })}
                  />
                  <RowTools
                    id={`item-${item.id}`}
                    name={item.label.trim() || "名前のない練習"}
                    index={i}
                    count={draft.items.length}
                    consequence="この練習を消す。前の記録は消えず、その日の分数と記録の画面に入ったまま。"
                    onMove={(by) => form.setDraft({ ...draft, items: move(draft.items, i, by) })}
                    onRemove={() => {
                      form.setDraft(removeItem(draft, item.id));
                      focusSoon("item-add");
                    }}
                  />
                </div>
              </details>
            </li>
          );
        })}
      </ol>
      <button type="button" id="item-add" class="plain stock add-row" aria-disabled={full} onClick={add}>
        {full ? `練習は ${MAX_ITEMS} まで` : "練習を足す"}
      </button>

      <div class="settings-sub" role="group" aria-labelledby="links-title">
        <h3 id="links-title">画面と結び付ける練習</h3>
        <p class="hint">
          その画面で練習した分を、選んだ毎日の練習に記録する。通話のまとめを結び付けた練習のシートには、まとめを貼る欄が出て、通話の分をその練習に記録する。1
          つの練習に結び付けるものは 1 つまで。
        </p>
        {ACTIVITIES.map((activity) => (
          <div class="field" key={activity}>
            <label class="field-label" for={`link-${activity}`}>
              {ACTIVITY_NAME[activity]}
            </label>
            <select
              id={`link-${activity}`}
              class="select"
              value={draft.links[activity] ?? ""}
              onChange={(event) => form.setDraft(link(draft, activity, event.currentTarget.value || null))}
            >
              <option value="">結び付けない</option>
              {draft.items
                .filter(({ cadence }) => cadence === "daily")
                .map(({ id, label }) => (
                  <option key={id} value={id}>
                    {label.trim() || "名前のない練習"}
                  </option>
                ))}
            </select>
          </div>
        ))}
      </div>
      <SaveBar form={form} onSave={() => form.save(firstProblem("item", problems), persist, "メニュー")} />
    </section>
  );
}

/** 練習の見出しの下の一言。`毎日 5〜30 分・任意・URL・録音の画面` */
function itemNote(item: ItemDraft, links: MenuDraft["links"]): string {
  const [min, max] = [item.min.trim(), item.max.trim()];
  const amount = max === "" || max === min ? min : `${min}〜${max}`;
  const daily = item.cadence === "daily";
  return [
    daily ? `毎日 ${amount} 分` : `毎週 ${amount} 回`,
    ...(daily && item.optional ? ["任意"] : []),
    ...(item.takesSource ? ["URL"] : []),
    ...(item.parts.length > 0 ? [`区切り ${item.parts.length}`] : []),
    ...ACTIVITIES.filter((activity) => links[activity] === item.id).map((activity) => ACTIVITY_NAME[activity]),
  ].join("・");
}

/**
 * 本などの区切り。名前・終わりのテストの問題の数・カードの文法を、区切りごとに書く。
 * 区切りがあると、今日の画面がこの順に次の区切りをすすめ、シートで区切りとテストの点数を記録に付ける。
 */
function PartsEditor({
  id,
  parts,
  problem,
  onChange,
}: {
  id: string;
  parts: readonly PartDraft[];
  problem: string | undefined;
  onChange: (parts: PartDraft[]) => void;
}) {
  const full = parts.length >= MAX_PARTS;
  const set = (i: number, part: PartDraft) => onChange(parts.with(i, part));
  const add = () => {
    if (full) return;
    const part = newPart();
    onChange([...parts, part]);
    focusSoon(`${id}-${part.id}-name`);
  };
  return (
    <div class="parts" role="group" aria-labelledby={id}>
      {/* 直すところがあれば、保存を押したときにここへフォーカスを移す（firstProblem の id）。 */}
      <h3 id={id} class="field-label" tabIndex={-1}>
        区切り（本の章など。なくてよい）
      </h3>
      <p class="hint">この順に進める。終わりのテストの点数を記録に付け、1 周目のあとは点の低い区切りから解き直す。カードの文法を選ぶと、その区切りを終えてから {GRAMMAR_DAYS} 日、カードがその文法になる。</p>
      {parts.length > 0 && (
        <ol class="rows">
          {parts.map((part, i) => (
            <li class="row part-row" key={part.id}>
              <TextField
                id={`${id}-${part.id}-name`}
                label={`区切り ${i + 1} の名前`}
                value={part.name}
                maxLength={MAX_PART_NAME}
                problem={undefined}
                onInput={(name) => set(i, { ...part, name })}
              />
              <div class="range">
                <TextField
                  id={`${id}-${part.id}-questions`}
                  label="テストの問題の数"
                  value={part.questions}
                  numeric
                  problem={undefined}
                  onInput={(questions) => set(i, { ...part, questions })}
                />
                <div class="field">
                  <label class="field-label" for={`${id}-${part.id}-grammar`}>
                    カードの文法
                  </label>
                  <select
                    id={`${id}-${part.id}-grammar`}
                    class="select"
                    value={part.grammar ?? ""}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      set(i, { ...part, grammar: isGrammarId(value) ? value : null });
                    }}
                  >
                    <option value="">結ばない</option>
                    {GRAMMAR.map(({ id: grammarId, name }) => (
                      <option key={grammarId} value={grammarId}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <RowTools
                id={`${id}-${part.id}`}
                name={part.name.trim() || `区切り ${i + 1}`}
                index={i}
                count={parts.length}
                keepOne={false}
                consequence="この区切りを消す。前の記録は消えない。"
                onMove={(by) => onChange(move(parts, i, by))}
                onRemove={() => {
                  onChange(parts.filter(({ id: other }) => other !== part.id));
                  focusSoon(`${id}-add`);
                }}
              />
            </li>
          ))}
        </ol>
      )}
      {problem !== undefined && (
        <p class="problem" id={`${id}-problem`}>
          {problem}
        </p>
      )}
      <button type="button" id={`${id}-add`} class="plain stock add-row" aria-disabled={full} onClick={add}>
        {full ? `区切りは ${MAX_PARTS} まで` : "区切りを足す"}
      </button>
    </div>
  );
}

/**
 * カードの欄。文を作る場面をここで変える。難しさと文法の単元は、カードの画面の設定にあるので、そこを開く。
 * カードの設定をここにも足すときは、この欄に並べる。
 */
function CardsSection({ settings, onSaved, notify }: SettingsProps) {
  const form = useForm("scenes", settings.scenes, notify);
  const scenes = form.draft;
  const problems = sceneProblems(scenes);
  const shown: RowProblems<"text"> = form.checked ? problems : new Map();
  const full = scenes.length >= MAX_SCENES;

  const add = () => {
    if (full) return;
    form.setDraft([...scenes, ""]);
    focusSoon(`scene-${scenes.length}-text`);
  };

  return (
    <section class="settings-group" aria-labelledby="cards-title">
      <h2 id="cards-title">カード</h2>
      <div class="settings-sub" role="group" aria-labelledby="scenes-title">
        <h3 id="scenes-title">文を作る場面</h3>
        <p class="hint">LLM は、この中から場面を選んで文を作る。消しても、もうあるカードは残る。</p>
        <ol class="rows">
          {scenes.map((scene, i) => (
            <li class="row scene-row" key={i}>
              <TextField
                id={`scene-${i}-text`}
                label={`場面 ${i + 1}`}
                hideLabel
                value={scene}
                maxLength={MAX_SCENE}
                problem={shown.get(String(i))?.text}
                onInput={(text) => form.setDraft(scenes.with(i, text))}
              />
              <RowTools
                id={`scene-${i}`}
                name={scene.trim() || `場面 ${i + 1}`}
                index={i}
                count={scenes.length}
                movable={false}
                consequence="この場面を消す。もうあるカードは残る。"
                onMove={() => undefined}
                onRemove={() => {
                  form.setDraft(scenes.toSpliced(i, 1));
                  focusSoon("scene-add");
                }}
              />
            </li>
          ))}
        </ol>
        <button type="button" id="scene-add" class="plain stock add-row" aria-disabled={full} onClick={add}>
          {full ? `場面は ${MAX_SCENES} まで` : "場面を足す"}
        </button>
        <SaveBar form={form} onSave={() => form.save(firstProblem("scene", problems), () => saveSlice("scenes", scenes, onSaved), "場面")} />
      </div>

      <div class="settings-sub" role="group" aria-labelledby="tuning-title">
        <h3 id="tuning-title">難しさと文法の単元</h3>
        <a class="item stock link-row" href="#cards/settings">
          <span class="item-text">
            <span class="item-label">カードの画面の設定で変える</span>
            <span class="item-note">
              いまは {LEVEL_INFO[settings.level].name}・{settings.unit === null ? "文法はおまかせ" : grammarOf(settings.unit).name}
            </span>
          </span>
          <ChevronIcon />
        </a>
      </div>
    </section>
  );
}

function ProviderSection({ settings, onSaved, notify }: SettingsProps) {
  const form = useForm("provider", settings.provider, notify);
  return (
    <section class="settings-group" aria-labelledby="provider-title">
      <h2 id="provider-title">LLM</h2>
      <p class="hint">
        カードの文を作るのと、録音を添削するのに使う。もう並んでいる仕事は、並べたときの LLM のまま。Qwen は、Worker に Ollama
        の場所を書いたときだけ使える。
      </p>
      <Segments
        name="provider"
        label="LLM"
        value={form.draft}
        options={[
          ["claude", "Claude"],
          ["qwen", "Qwen"],
        ]}
        onChange={form.setDraft}
      />
      <SaveBar form={form} onSave={() => form.save(null, () => saveSlice("provider", form.draft, onSaved), "LLM の設定")} />
    </section>
  );
}

/** 記録を消すと消えるものと、残るもの。確かめるシートに、この順で並べる。 */
const RESET_DELETES = [
  "練習の記録。今日の分数、続いた日数、今週の回数も 0 に戻る",
  "記録に付けた教材の URL・メモ・難しさの感想",
  "カードへの答え。どのカードも、まだ出していないカードに戻る",
  "録音と、文字にしたもの・添削",
  "録音の間違いから作ったカード",
  "通して録ったカードの録音と、その確かめ",
];
const RESET_KEEPS = [
  "練習のメニュー",
  "録音のお題、よく使う固有名詞、教材の候補の好み、カードの場面・難しさ・文法の単元、LLM の設定",
  "場面から作ったカードの文",
];

/** 試しに付けた記録を消して、始め直す。消す前に、消えるものと残るものをシートで見せて確かめる。 */
/** 端末の時計での `HH:MM`。 */
function nowClock(instant: number): string {
  const now = new Date(instant);
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

/** 通知の欄。時刻は設定として帳面に保存し、受け取るかどうかは端末ごとに決める。 */
function RemindersSection({ settings, onSaved, notify }: SettingsProps) {
  const form = useForm<ReminderDraft[]>("reminders", reminderDrafts(settings.reminders), notify);
  const rows = form.draft;
  const problems = reminderProblems(rows);
  const shown = form.checked ? problems : new Map<string, { time?: string }>();
  const full = rows.length >= MAX_REMINDERS;
  const persist = async () => reminderDrafts(await saveSlice("reminders", parseReminderTimes(rows.map(({ time }) => time), "reminders"), onSaved));

  const add = () => {
    if (full) return;
    // 空の欄だと、押して時刻を選ぶまで何も出ないので、端末の今の時刻を入れておく。
    const row = { id: `n${crypto.randomUUID().slice(0, 8)}`, time: nowClock(Date.now()) };
    // 時刻はもう入っているので、フォーカスは「時刻を足す」に残し、続けて足せるようにする。
    form.setDraft([...rows, row]);
  };

  return (
    <section class="settings-group" aria-labelledby="reminders-title">
      <h2 id="reminders-title">通知</h2>
      <p class="hint">書いた時刻に、今日の目標に届いていなければ、通知を受け取る端末に知らせる。届いていれば送らない。時刻から 5 分ほど遅れて届くことがある。</p>
      {rows.length > 0 && (
        <ul class="reminder-rows">
          {rows.map((row, i) => {
            const problem = shown.get(row.id)?.time;
            const id = `reminder-${row.id}-time`;
            return (
              <li key={row.id}>
                <div class="reminder-line">
                  <label class="visually-hidden" for={id}>
                    時刻 {i + 1}
                  </label>
                  <input
                    id={id}
                    class="text reminder-time"
                    type="time"
                    value={row.time}
                    aria-invalid={problem === undefined ? undefined : "true"}
                    aria-describedby={problem === undefined ? undefined : `${id}-problem`}
                    onInput={(event) => form.setDraft(rows.with(i, { ...row, time: event.currentTarget.value }))}
                  />
                  <button
                    type="button"
                    class="text-button"
                    aria-label={`${row.time === "" ? `時刻 ${i + 1}` : row.time}を外す`}
                    onClick={() => {
                      form.setDraft(rows.filter(({ id: other }) => other !== row.id));
                      focusSoon("reminder-add");
                    }}
                  >
                    外す
                  </button>
                </div>
                {problem !== undefined && (
                  <p class="problem" id={`${id}-problem`}>
                    {problem}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <button type="button" id="reminder-add" class="plain stock add-row" aria-disabled={full} onClick={add}>
        {full ? `時刻は ${MAX_REMINDERS} つまで` : "時刻を足す"}
      </button>
      <SaveBar form={form} onSave={() => form.save(firstProblem("reminder", problems), persist, "通知の時刻")} />
      <PushDevice notify={notify} />
    </section>
  );
}

type Device = { readonly kind: "loading" } | { readonly kind: "noKey" } | { readonly kind: "failed" } | { readonly kind: "ready"; readonly key: string; readonly state: PushState };

const DEVICE_NOTE: Readonly<Record<"unsupported" | "notInstalled" | "denied" | "noKey" | "failed", string>> = {
  unsupported: "このブラウザでは通知を受け取れない。",
  notInstalled: "Safari の共有のメニューからホーム画面に追加し、ホーム画面から開くと、通知を受け取れる。",
  denied: "通知を許していない。設定のアプリの「通知」で、このアプリの通知を許す。",
  noKey: "Worker に通知の鍵がない。wrangler.jsonc の VAPID_PUBLIC_KEY と secret の VAPID_PRIVATE_KEY を入れる。",
  failed: "この端末の通知の状態を読めなかった。読み込み直す。",
};

/** この端末で通知を受け取るか。受け取っていれば、試しに送るか止められる。 */
function PushDevice({ notify }: { notify: Notify }) {
  const [device, setDevice] = useState<Device>({ kind: "loading" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      const { publicKey } = await fetchPushKey();
      if (publicKey === null) return setDevice({ kind: "noKey" });
      setDevice({ kind: "ready", key: publicKey, state: await readPushState(publicKey) });
    })().catch(() => setDevice({ kind: "failed" }));
  }, []);

  const act = async (run: () => Promise<PushState | null>, failed: string) => {
    if (busy || device.kind !== "ready") return;
    setBusy(true);
    try {
      const state = await run();
      if (state !== null) setDevice({ ...device, state });
    } catch (error) {
      notify(`${failed}。${FAILURE_TEXT[failureOf(error)]}`);
    } finally {
      setBusy(false);
    }
  };

  if (device.kind === "loading") return null;
  if (device.kind !== "ready") return <p class="hint">{DEVICE_NOTE[device.kind]}</p>;
  const { key, state } = device;
  if (state.kind === "unsupported" || state.kind === "notInstalled" || state.kind === "denied") return <p class="hint">{DEVICE_NOTE[state.kind]}</p>;
  if (state.kind === "off") {
    return (
      <>
        <button type="button" class="next stock push-start" aria-disabled={busy} onClick={() => void act(() => startPush(key), "通知を受け取れるようにできなかった")}>
          この端末で通知を受け取る
        </button>
        <p class="hint">押すと、通知を許すか聞かれる。</p>
      </>
    );
  }
  if (state.kind !== "on") return null;
  const { subscription } = state;
  const test = async () => {
    const { result } = await sendTestPush(subscription.endpoint);
    if (result === "sent") notify("試しの通知を送った");
    else if (result === "gone") {
      notify("この端末には届かなくなっていた。もう一度、受け取るを押す");
      return { kind: "off" } as const;
    } else notify("試しの通知を送れなかった。少したってから、もう一度");
    return null;
  };
  return (
    <>
      <p class="push-state">この端末に届く</p>
      <div class="push-buttons">
        <button type="button" class="plain stock" aria-disabled={busy} onClick={() => void act(test, "試しの通知を送れなかった")}>
          試しに送る
        </button>
        <button type="button" class="plain stock" aria-disabled={busy} onClick={() => void act(() => stopPush(subscription), "通知を止められなかった")}>
          止める
        </button>
      </div>
    </>
  );
}

function RecordsSection({ notify }: { notify: Notify }) {
  const [asking, setAsking] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const closed = () => {
    setAsking(false);
    requestAnimationFrame(() => opener.current?.focus());
  };
  return (
    <section class="settings-group" aria-labelledby="records-title">
      <h2 id="records-title">記録</h2>
      <p class="hint">試しに付けた記録を消して、始め直せる。メニュー・設定・場面から作ったカードの文は残る。</p>
      <button type="button" ref={opener} class="plain stock reset-open" aria-haspopup="dialog" onClick={() => setAsking(true)}>
        記録を消す
      </button>
      {asking && <ResetSheet notify={notify} onClose={closed} />}
    </section>
  );
}

/**
 * 記録を消す前に確かめるシート。開いたら「やめる」へフォーカスを移す。やめる、中身の外、Escape のどれでも、消さずに閉じる。
 * 消している間は閉じず、消せたらシートを閉じて知らせを出し、消せなければシートの中にわけを出す。
 */
function ResetSheet({ notify, onClose }: { notify: Notify; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [resetting, setResetting] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    dialog.current?.showModal();
    cancel.current?.focus();
  }, []);

  const dismiss = () => !resetting && dialog.current?.close();

  const reset = async () => {
    if (resetting) return;
    setResetting(true);
    setStatus(null);
    try {
      await resetRecords();
      notify("記録を消した");
      dialog.current?.close();
    } catch (error) {
      setStatus(`消せなかった。${FAILURE_TEXT[failureOf(error)]}`);
      setResetting(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      class="sheet"
      aria-modal="true"
      aria-labelledby="reset-title"
      aria-describedby="reset-note"
      onClose={onClose}
      onCancel={(event) => resetting && event.preventDefault()}
      onClick={(event) => event.target === event.currentTarget && dismiss()}
    >
      <div class="sheet-body">
        <span class="grabber" aria-hidden="true" />
        <header class="sheet-head">
          <div>
            <h2 id="reset-title">記録を消す</h2>
            <p id="reset-note">消した記録は、元に戻せない。</p>
          </div>
        </header>
        <section class="steps" aria-labelledby="reset-deletes">
          <h3 id="reset-deletes">消すもの</h3>
          <ul>
            {RESET_DELETES.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
        <section class="steps" aria-labelledby="reset-keeps">
          <h3 id="reset-keeps">残すもの</h3>
          <ul>
            {RESET_KEEPS.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
        <div class="confirm-buttons">
          <button type="button" ref={cancel} class="plain stock" aria-disabled={resetting} onClick={dismiss}>
            やめる
          </button>
          <button type="button" class="plain stock confirm-yes" aria-disabled={resetting} onClick={() => void reset()}>
            {resetting ? "消している" : "消す"}
          </button>
        </div>
        <p class="sheet-status" role="status">
          {status}
        </p>
      </div>
    </dialog>
  );
}

/** 変えたところがあるときだけ出す。保存している間は、どちらも押せない。 */
function SaveBar({ form, onSave }: { form: Pick<Form<unknown>, "dirty" | "saving" | "reset">; onSave: () => void }) {
  if (!form.dirty && !form.saving) return null;
  return (
    <div class="save-bar">
      <p class="hint">{form.saving ? "保存している" : "まだ保存していない"}</p>
      <div class="save-buttons">
        <button type="button" class="plain stock" aria-disabled={form.saving} onClick={() => !form.saving && form.reset()}>
          元に戻す
        </button>
        <button type="button" class="plain stock save" aria-disabled={form.saving} onClick={onSave}>
          保存する
        </button>
      </div>
    </div>
  );
}

function TextField({
  id,
  label,
  value,
  problem,
  onInput,
  maxLength,
  numeric = false,
  multiline = false,
  rows = 3,
  verbatim = false,
  hideLabel = false,
}: {
  id: string;
  label: string;
  value: string;
  problem: string | undefined;
  onInput: (value: string) => void;
  maxLength?: number;
  numeric?: boolean;
  /** 改行を書ける欄にする。 */
  multiline?: boolean;
  /** 改行を書ける欄の、はじめの行の数。 */
  rows?: number;
  /** 名前を書いたとおりに残す欄にする。iPhone の自動の直しと、頭を大文字にする働きを切る。 */
  verbatim?: boolean;
  hideLabel?: boolean;
}) {
  const shared = {
    id,
    value,
    autocomplete: "off",
    // autocorrect は、Chrome と新しい Safari では真偽の property で、"off" を渡すと on になる。autoCorrect と書き、属性として付ける。
    ...(verbatim ? { autocapitalize: "off" as const, autoCorrect: "off", spellcheck: false } : {}),
    "aria-invalid": problem === undefined ? undefined : ("true" as const),
    "aria-describedby": problem === undefined ? undefined : `${id}-problem`,
    onInput: (event: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => onInput(event.currentTarget.value),
  };
  return (
    <div class="field">
      <label class={hideLabel ? "visually-hidden" : "field-label"} for={id}>
        {label}
      </label>
      {multiline ? (
        <textarea class="text area" rows={rows} {...shared} />
      ) : (
        <input
          class="text"
          type="text"
          enterKeyHint="done"
          {...shared}
          {...(maxLength === undefined ? {} : { maxLength })}
          {...(numeric ? { inputMode: "numeric", pattern: "[0-9]*", maxLength: 3 } : {})}
        />
      )}
      {problem !== undefined && (
        <p class="problem" id={`${id}-problem`}>
          {problem}
        </p>
      )}
    </div>
  );
}

/** 2 つか 3 つから 1 つを選ぶ。選んだものは --ink の地にする。 */
function Segments<T extends string>({
  name,
  label,
  value,
  options,
  onChange,
}: {
  name: string;
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset class="segments">
      <legend class="visually-hidden">{label}</legend>
      {options.map(([option, text]) => (
        <label key={option}>
          <input type="radio" class="visually-hidden" name={name} checked={value === option} onChange={() => onChange(option)} />
          <span>{text}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** 行を動かすボタンと消すボタン。消すときは、画面の中の枠で確かめる。 */
function RowTools({
  id,
  name,
  index,
  count,
  movable = true,
  keepOne = true,
  consequence,
  onMove,
  onRemove,
}: {
  id: string;
  name: string;
  index: number;
  count: number;
  movable?: boolean;
  /** 最後の 1 行は消させない。区切りのように、なくてよい行では false にする。 */
  keepOne?: boolean;
  consequence: string;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const last = keepOne && count <= 1;
  const shift = (by: -1 | 1, edge: boolean) => {
    if (edge) return;
    onMove(by);
    focusSoon(`${id}-${by < 0 ? "up" : "down"}`);
  };

  if (asking) {
    return (
      <div class="confirm">
        <p>{consequence}</p>
        <div class="confirm-buttons">
          <button
            type="button"
            id={`${id}-cancel`}
            class="plain stock"
            onClick={() => {
              setAsking(false);
              focusSoon(`${id}-remove`);
            }}
          >
            やめる
          </button>
          <button
            type="button"
            class="plain stock confirm-yes"
            onClick={() => {
              setAsking(false);
              onRemove();
            }}
          >
            消す
          </button>
        </div>
      </div>
    );
  }
  return (
    <div class="row-tools">
      {movable && (
        <>
          <button type="button" id={`${id}-up`} class="text-button tool" aria-disabled={index === 0} onClick={() => shift(-1, index === 0)}>
            <ArrowIcon direction="up" />
            <span class="visually-hidden">上へ。{name}</span>
          </button>
          <button
            type="button"
            id={`${id}-down`}
            class="text-button tool"
            aria-disabled={index === count - 1}
            onClick={() => shift(1, index === count - 1)}
          >
            <ArrowIcon direction="down" />
            <span class="visually-hidden">下へ。{name}</span>
          </button>
        </>
      )}
      <button
        type="button"
        id={`${id}-remove`}
        class="text-button tool"
        aria-disabled={last}
        onClick={() => {
          if (last) return;
          setAsking(true);
          focusSoon(`${id}-cancel`);
        }}
      >
        消す<span class="visually-hidden">。{name}</span>
      </button>
    </div>
  );
}
