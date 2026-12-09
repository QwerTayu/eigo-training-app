import { render } from "preact";
import { App } from "./App.tsx";
import "./style.css";
import { inlineTouchIcon } from "./touch-icon.ts";

inlineTouchIcon();
render(<App />, document.body);
if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js");
