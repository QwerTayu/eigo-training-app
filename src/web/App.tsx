import { useEffect, useState } from "preact/hooks";
import { Cards } from "./Cards.tsx";
import { Recording } from "./Recording.tsx";
import { Today } from "./Today.tsx";

/** 下のタブ。記録は、まだ中身がない。`#recording/12` のように、タブの下の画面も同じタブにする。 */
const TABS = [
  { hash: "#today", label: "今日" },
  { hash: "#cards", label: "カード" },
  { hash: "#recording", label: "録音" },
  { hash: "#history", label: "記録" },
] as const;

type Tab = (typeof TABS)[number];

const currentTab = (): Tab => TABS.find(({ hash }) => location.hash === hash || location.hash.startsWith(`${hash}/`)) ?? TABS[0];

export function App() {
  const [tab, setTab] = useState(currentTab);

  useEffect(() => {
    const follow = () => setTab(currentTab());
    addEventListener("hashchange", follow);
    return () => removeEventListener("hashchange", follow);
  }, []);

  return (
    <div class="app">
      {tab.hash === "#today" ? (
        <Today />
      ) : tab.hash === "#cards" ? (
        <Cards />
      ) : tab.hash === "#recording" ? (
        <Recording />
      ) : (
        <main class="screen">
          <h1>{tab.label}</h1>
          <p class="message">まだない</p>
        </main>
      )}
      <nav class="tabs" aria-label="画面">
        {TABS.map(({ hash, label }) => (
          <a key={hash} href={hash} aria-current={hash === tab.hash ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
    </div>
  );
}
