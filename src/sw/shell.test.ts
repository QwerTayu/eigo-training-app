import { expect, test } from "vitest";
import { strategyFor } from "./shell.ts";

const ORIGIN = "https://eigo.example.com";
const get = (path: string) => strategyFor({ method: "GET", url: `${ORIGIN}${path}` }, ORIGIN);

test("/api と Access の経路は、取っておかない", () => {
  for (const path of ["/api/today", "/api/log/undo", "/api", "/cdn-cgi/access/logout"]) expect(get(path)).toBeNull();
});

test("ページとアイコンはネットを先に、ハッシュの付いたファイルは取っておいたものを先に使う", () => {
  expect(get("/")).toBe("network-first");
  expect(get("/manifest.webmanifest")).toBe("network-first");
  expect(get("/assets/index-3f9a.js")).toBe("cache-first");
  expect(get("/apis-and-more")).toBe("network-first");
});

test("GET でないものと、ほかの origin のものには手を出さない", () => {
  expect(strategyFor({ method: "POST", url: `${ORIGIN}/` }, ORIGIN)).toBeNull();
  expect(strategyFor({ method: "GET", url: "https://fonts.googleapis.com/css2" }, ORIGIN)).toBeNull();
});
