import { useEffect, useState } from "preact/hooks";
import { Cards } from "./Cards.tsx";
import { History } from "./History.tsx";
import { Recording } from "./Recording.tsx";
import { SettingsScreen } from "./Settings.tsx";
import { Today } from "./Today.tsx";

/** 下のタブ。`#recording/12` や `#today/settings` のように、タブの下の画面も同じタブにする。 */
const TABS = [
  { hash: "#today", label: "今日" },
  { hash: "#cards", label: "カード" },
  { hash: "#recording", label: "録音" },
  { hash: "#history", label: "記録" },
] as const;

type Tab = (typeof TABS)[number];

const tabOf = (current: string): Tab => TABS.find(({ hash }) => current === hash || current.startsWith(`${hash}/`)) ?? TABS[0];

/** 設定の画面。今日の画面の見出しの「設定」から開く。 */
const SETTINGS_HASH = "#today/settings";

export function App() {
  const [hash, setHash] = useState(() => location.hash);
  const tab = tabOf(hash);

  useEffect(() => {
    const follow = () => setHash(location.hash);
    addEventListener("hashchange", follow);
    return () => removeEventListener("hashchange", follow);
  }, []);

  return (
    <div class="app">
      {hash === SETTINGS_HASH ? (
        <SettingsScreen />
      ) : tab.hash === "#today" ? (
        <Today />
      ) : tab.hash === "#cards" ? (
        <Cards />
      ) : tab.hash === "#recording" ? (
        <Recording />
      ) : (
        <History />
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
