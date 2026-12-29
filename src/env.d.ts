/// <reference types="astro/client" />

declare module "cloudflare:workers" {
  export const env: import("./auth/workos-port.ts").AuthEnv &
    import("./lib/api.ts").ApiEnv & {
      /** Counts one person's pages (cloudflare.config.ts). */
      PAGE_LIMIT: { limit(of: { key: string }): Promise<{ success: boolean }> };
    };
}

interface Request {
  /** Where Cloudflare thinks the person is. Absent outside Cloudflare. */
  readonly cf?: { readonly timezone?: string };
}

declare namespace App {
  interface Locals {
    cfContext: { waitUntil(work: Promise<unknown>): void };
    /** Who is signed in. Null on the pages that need no sign-in. */
    person: import("./auth/session.ts").Person | null;
    /** Their sign-in, for the calls this Worker makes. Never put in a page. */
    token: string;
    /** Their families and organisations, asked for once per page. */
    workspaces: import("./lib/api.ts").Answer<
      import("./lib/api.ts").Workspace[]
    >;
    theme: import("./lib/preferences.ts").Theme;
  }
}
