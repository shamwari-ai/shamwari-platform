// @ts-check
import cloudflare from "@astrojs/cloudflare";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

/**
 * Every page is rendered on the server. The browser gets HTML, stylesheets and
 * the shell's few small scripts, and never a token.
 */
export default defineConfig({
  site: "https://admin.shamwari.ai",
  output: "server",
  adapter: cloudflare({ imageService: "passthrough" }),
  // The only session is the sealed sign-in cookie (src/auth/session.ts).
  session: false,
  devToolbar: { enabled: false },
  // The CSP allows files only: no inline style, no inline script.
  build: { inlineStylesheets: "never" },
  // src/middleware.ts refuses cross-site posts itself, by the same rule.
  security: { checkOrigin: false },
  vite: {
    plugins: [tailwindcss()],
    build: { assetsInlineLimit: 0 },
    // @bundu/ui ships TypeScript and .astro sources, not built JS.
    ssr: { noExternal: ["@bundu/ui"] },
  },
});
