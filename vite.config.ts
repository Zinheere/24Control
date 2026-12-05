import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";

const SERVER_PORT = process.env.PORT ?? "3000";

// Client root is src/client; the Node server serves dist/client in production.
export default defineConfig({
  root: "src/client",
  plugins: [svelte()],
  build: { outDir: "../../dist/client", emptyOutDir: true },
  server: {
    port: 5173,
    proxy: {
      "/ws": { target: `ws://localhost:${SERVER_PORT}`, ws: true },
      "/api": `http://localhost:${SERVER_PORT}`,
    },
  },
});
