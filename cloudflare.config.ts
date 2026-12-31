import { bindings, defineConfig, defineWorker, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// the online database; this ID is not a secret
const ONLINE_DATABASE_ID = "87b10016-ca2d-4cdf-bff9-da80564e334d";

export default defineConfig(({ mode }) => ({
  worker: defineWorker({
    name: "fluency-flix-beta",
    compatibilityDate: "2026-12-17",
    entrypoint,
    exports: {
      ChatUser: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
      FIREBASE_PROJECT_ID: bindings.text("fluency-fetch"),
      // Declare bindings here with `import { bindings, defineConfig } from 'cf/config'`.
      // No options are needed for local development:
      // MY_KV: bindings.kv(),
      // online: the real database. On your computer: the local one, without an ID
      DB: bindings.d1(mode === "production" ? { id: ONLINE_DATABASE_ID } : {}),
      // the key for push notifications. It's a secret, so its value is in .dev.vars, not here
      PUSH_KEY: bindings.secret(),
      // MY_BUCKET: bindings.r2(),
      // MY_VAR: bindings.text('my-variable'),
    },
  }),
}));