// Static SPA build used only for hosting the UI on a plain web server.
// The normal `npm run build` keeps the SSR/Nitro setup for the desktop app.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

export default defineConfig({
  tanstackStart: {
    server: { entry: "server" },
    spa: { enabled: true },
  },
  nitro: false,
});
