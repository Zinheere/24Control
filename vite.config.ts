import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { readFileSync } from "node:fs";

const SERVER_PORT = process.env.PORT ?? "3000";
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  version: string;
};

// Client root is src/client; the Node server serves dist/client in production.
export default defineConfig({
  root: "src/client",
  plugins: [svelte()],
  define: { __APP_VERSION__: JSON.stringify(version) },
  build: { outDir: "../../dist/client", emptyOutDir: true },
  server: {
    port: 5173,
    proxy: {
      "/ws": { target: `ws://localhost:${SERVER_PORT}`, ws: true },
      "/api": `http://localhost:${SERVER_PORT}`,
    },
  },
});
