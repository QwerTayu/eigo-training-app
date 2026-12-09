import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";

export default defineConfig({
  root: "src/web",
  build: { outDir: "../../dist/web", emptyOutDir: true },
  plugins: [serviceWorker()],
});

/** src/sw/sw.ts を、名前を変えずに /sw.js に置く。Service Worker の範囲は、置いた場所で決まるため。 */
function serviceWorker(): Plugin {
  return {
    name: "service-worker",
    apply: "build",
    buildStart() {
      this.emitFile({ type: "chunk", id: join(import.meta.dirname, "src/sw/sw.ts"), fileName: "sw.js" });
    },
  };
}
