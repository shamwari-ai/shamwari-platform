/**
 * Runs before every page: refuses posts from other sites, finds out who is
 * signed in, and adds the security headers. A page that needs a sign-in is
 * never rendered without one.
 */
import { env } from "cloudflare:workers";
import { defineMiddleware } from "astro:middleware";

import { type Session, jwtClaims, readSession } from "./auth/session.ts";
import { depsOf, makePort } from "./auth/workos-port.ts";
import { PICTURES, myWorkspaces } from "./lib/api.ts";
import { isCrossSitePost } from "./lib/origin.ts";
import { THEME_COOKIE, parseTheme } from "./lib/preferences.ts";

/** The only addresses that answer somebody who is not signed in. */
const OPEN = new Set([
  "/sign-in",
  "/auth/login",
  "/auth/logout",
  "/callback",
  "/preferences/theme",
  "/unavailable",
]);

const HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "cross-origin-opener-policy": "same-origin",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "x-robots-tag": "noindex, nofollow",
};

/**
 * Files from this site only. The nonce is for Cloudflare, which copies it onto
 * the script its bot protection adds. No form-action: signing out can redirect.
 */
function contentSecurityPolicy(): string {
  const nonce = btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))),
  );
  return `default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self'; img-src 'self' data: ${PICTURES}; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`;
}

function finish(response: Response, setCookie: string | null): Response {
  const out = new Response(response.body, response);
  for (const [name, value] of Object.entries(HEADERS))
    if (!out.headers.has(name)) out.headers.set(name, value);
  // Astro's dev server writes inline scripts.
  if (!import.meta.env.DEV)
    out.headers.set("content-security-policy", contentSecurityPolicy());
  // Every page is about one person: nothing keeps a copy.
  out.headers.set("cache-control", "private, no-store");
  if (setCookie) out.headers.append("set-cookie", setCookie);
  return out;
}

/**
 * One person can't use up the calls that all of Shamwari shares at the Servers
 * API. If the counter itself fails, the page is served.
 */
async function isTooFast(token: string): Promise<boolean> {
  const sid = jwtClaims(token)?.sid;
  if (typeof sid !== "string") return false;
  try {
    return !(await env.PAGE_LIMIT.limit({ key: sid })).success;
  } catch {
    return false;
  }
}

export const onRequest = defineMiddleware(async (context, next) => {
  const { request, url, locals, cookies } = context;
  locals.theme = parseTheme(cookies.get(THEME_COOKIE)?.value);
  locals.person = null;
  locals.token = "";
  locals.workspaces = { ok: false, why: "signed-out" };

  if (isCrossSitePost(request, url)) {
    await request.arrayBuffer().catch(() => undefined);
    return finish(new Response("Refused.", { status: 403 }), null);
  }
  if (OPEN.has(url.pathname)) return finish(await next(), null);

  let session: Session;
  try {
    session = await readSession(request, depsOf(env, await makePort(env)));
  } catch (err) {
    console.error("sign-in:", err instanceof Error ? err.message : "failed");
    session = { status: "unavailable" };
  }
  // Our fault, not theirs: say so, and leave the sign-in alone.
  if (session.status === "unavailable")
    return finish(await context.rewrite("/unavailable"), null);
  if (session.status === "out")
    return finish(context.redirect("/sign-in", 302), session.setCookie);

  if (await isTooFast(session.token))
    return finish(
      new Response("Too many pages at once. Try again in a minute.", {
        status: 429,
        headers: { "retry-after": "60" },
      }),
      session.setCookie,
    );

  locals.person = session.person;
  locals.token = session.token;
  locals.workspaces = await myWorkspaces(env, session.token);
  return finish(await next(), session.setCookie);
});
