import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare()],
  environments: {
    client: {
      build: {
        rolldownOptions: { input: ["index.html", "watch/index.html", "stats/index.html", "chat/index.html"] },
      },
    },
  },
});