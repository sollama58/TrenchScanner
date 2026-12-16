import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The site's pixel bots, as build.mjs bundles them (its "@site/pixelBot" alias), so the panel's
// tests draw the real bots. The site's map stays mocked in its tests.
export default defineConfig({
  resolve: {
    alias: {
      "@site/pixelBot": fileURLToPath(new URL("../web/src/embed/pixelBot.ts", import.meta.url)),
    },
  },
});
