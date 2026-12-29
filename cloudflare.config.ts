import { bindings, defineConfig, exports } from "cf/config";

/**
 * The Worker behind admin.shamwari.ai. It is its own Worker, so a fault or a
 * release here cannot touch the app (README, "How it runs").
 *
 * It has NO public address on purpose: no route, no domain, no workers.dev, no
 * previews. The address is added only after a security review and the owner's
 * own yes (README, "Before anybody can reach it").
 */
export default defineConfig({
  accountId: "125a2dfbc21f76a25c980609609e8218",
  worker: {
    name: "shamwari-admin",
    entrypoint: "./src/worker.ts",
    compatibilityDate: "2026-10-01",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: false,
    previewUrls: false,
    exports: {
      SessionRefresh: exports.durableObject({ storage: "sqlite" }),
    },
    observability: {
      enabled: true,
      headSamplingRate: 1,
      // /callback carries the sign-in code and state: records keep no query.
      redactQueryString: true,
      traces: { enabled: true, headSamplingRate: 0.1 },
      issues: { enabled: true },
    },
    env: {
      ASSETS: bindings.assets(),
      // People's families and organisations, with no key: the Servers API knows
      // this Worker by `caller` and checks the person's own sign-in every time
      // (nyuchi-servers-api, docs/edge-front-door.md).
      SERVERS_API: bindings.worker({
        worker: "nyuchi-servers-api-edge",
        props: { caller: "shamwari-admin" },
      }),
      // The person's own plan and usage: GET /v1/usage, with their own sign-in.
      GATEWAY: bindings.worker({ worker: "shamwari-gateway" }),
      // Each person's pages, so that one can't use up what everybody shares.
      PAGE_LIMIT: bindings.rateLimit({
        namespace: "46001",
        simple: { limit: 120, period: 60 },
      }),
      // One instance per sign-in: a refresh token works once, so every renewal
      // passes through one place (src/auth/coordinator.ts).
      SESSION_REFRESH: bindings.durableObject({
        worker: "shamwari-admin",
        exportName: "SessionRefresh",
      }),
      // Public: the Mukoko Account application, the one every Mukoko app uses.
      WORKOS_CLIENT_ID: bindings.text("client_01KQBBSMQTSMTBN7HEC9KQBJC0"),
      WORKOS_REDIRECT_URI: bindings.text("https://admin.shamwari.ai/callback"),
      // By name only: the shared Mukoko sign-in secrets the app already uses. The
      // cookie's own key is made from SESSION_SECRET (src/auth/workos-port.ts).
      WORKOS_API_KEY: bindings.secretsStoreSecret({
        storeId: "56f84bfa8a564c54a95dbf4f4b4281b4",
        secretName: "CONSOLE_WORKOS_API_KEY",
      }),
      COOKIE_PASSWORD: bindings.secretsStoreSecret({
        storeId: "56f84bfa8a564c54a95dbf4f4b4281b4",
        secretName: "SESSION_SECRET",
      }),
    },
  },
});
