import { useEffect, useState } from "preact/hooks";
import { Cards } from "./Cards.tsx";
import { Today } from "./Today.tsx";

/** 下のタブ。録音と記録は、まだ中身がない。 */
const TABS = [
  { hash: "#today", label: "今日" },
  { hash: "#cards", label: "カード" },
  { hash: "#recording", label: "録音" },
  { hash: "#history", label: "記録" },
] as const;

type Tab = (typeof TABS)[number];

const currentTab = (): Tab => TABS.find(({ hash }) => hash === location.hash) ?? TABS[0];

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
