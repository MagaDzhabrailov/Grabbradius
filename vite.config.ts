import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

// Single source of truth for the shared package: alias straight to its TS source
// so Vite transforms it like first-party code (no separate build step needed).
export default defineConfig({
  root: "client",
  resolve: {
    alias: {
      "@quadradius/shared": fileURLToPath(
        new URL("./shared/src/index.ts", import.meta.url),
      ),
    },
  },
  server: {
    port: 5173,
    // In dev the client is served by Vite (5173) and the game server runs on 8080.
    // Proxy /ws so the client can always connect to a same-origin "/ws" endpoint.
    proxy: {
      "/ws": { target: "ws://localhost:8080", ws: true },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
