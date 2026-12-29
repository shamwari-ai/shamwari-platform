/**
 * Who is signed in. The rules, tested against a fake WorkOS; workos-port.ts is
 * the only file that talks to the real one. They are the rules of the Shamwari
 * app's own sign-in (shamwari, site/worker/session.ts):
 *
 *  - The browser holds one sealed, HttpOnly cookie and never a token.
 *  - Nothing in the request decides where a person lands after signing in.
 *  - The state of a sign-in is random, works once, and is compared in constant time.
 *  - Only a clear "no" from WorkOS ends a session. An outage is not a sign-out.
 *  - Renewals of one session run one at a time, because a refresh token works once.
 */
export type CheckResult =
  | { status: "valid"; accessToken: string; sid: string }
  | { status: "expired"; sid: string }
  | { status: "invalid" }
  /** We could not tell. Never a sign-out. */
  | { status: "unavailable" };

export type RefreshResult =
  | { status: "ok"; sealed: string; accessToken: string }
  | { status: "denied" }
  | { status: "retry"; retryAfter?: number };

export interface Person {
  name: string | null;
  email: string | null;
}

export interface AuthPort {
  authorizationUrl(state: string): string;
  /** Null when WorkOS refused the code or could not be reached. */
  exchangeCode(code: string): Promise<{ sealed: string } | null>;
  check(sealed: string): Promise<CheckResult>;
  /** Read from the cookie: no call to WorkOS. */
  person(sealed: string): Promise<Person | null>;
  /** End the WorkOS session. Best effort. */
  revoke(sealed: string): Promise<void>;
}

export interface Deps {
  port: AuthPort;
  refresh(sid: string, sealed: string): Promise<RefreshResult>;
  now(): number;
}

/**
 * `__Host-` ties both cookies to this exact address: no other shamwari.ai site
 * can set or read them.
 */
export const SESSION_COOKIE = "__Host-shamwari_admin";
export const STATE_COOKIE = "__Host-shamwari_admin_state";

/** A browser silently drops a cookie over about 4096 bytes, so refuse it where it can be seen. */
export const MAX_COOKIE_VALUE = 3800;
/** Renew a token with less than this left, so a call never carries one about to lapse. */
export const RENEW_BELOW_SECONDS = 60;
/** The gateway refuses a token over an hour old, whatever its expiry says. */
export const RENEW_AFTER_AGE_SECONDS = 30 * 60;
const SESSION_MAX_AGE = 60 * 60 * 24 * 30;
const STATE_MAX_AGE = 600;

const cookie = (name: string, value: string, maxAge: number) =>
  `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
export const keepSession = (sealed: string) =>
  cookie(SESSION_COOKIE, sealed, SESSION_MAX_AGE);
export const endSession = () => cookie(SESSION_COOKIE, "", 0);
const keepState = (state: string) => cookie(STATE_COOKIE, state, STATE_MAX_AGE);
const endState = () => cookie(STATE_COOKIE, "", 0);

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name)
      return part.slice(at + 1).trim() || null;
  }
  return null;
}

/** The claims of a token that something else has already verified. */
export function jwtClaims(token: string): Record<string, unknown> | null {
  try {
    const part = (token.split(".")[1] ?? "")
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    const claims: unknown = JSON.parse(atob(part));
    return claims && typeof claims === "object" && !Array.isArray(claims)
      ? (claims as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export type Session =
  | { status: "in"; token: string; person: Person; setCookie: string | null }
  | { status: "out"; setCookie: string | null }
  | { status: "unavailable" };

/** The session a request carries, renewed when it is due. */
export async function readSession(req: Request, deps: Deps): Promise<Session> {
  const sealed = readCookie(req, SESSION_COOKIE);
  if (!sealed) return { status: "out", setCookie: null };
  const checked = await deps.port.check(sealed);
  if (checked.status === "unavailable") return { status: "unavailable" };
  if (checked.status === "invalid")
    return { status: "out", setCookie: endSession() };

  if (checked.status === "valid" && isFresh(checked.accessToken, deps.now()))
    return signedIn(deps, sealed, checked.accessToken, null);

  const renewed = await deps.refresh(checked.sid, sealed);
  if (renewed.status === "retry") return { status: "unavailable" };
  if (renewed.status === "denied" || renewed.sealed.length > MAX_COOKIE_VALUE)
    return { status: "out", setCookie: endSession() };
  // The old cookie's refresh token is spent, so the new one is always kept.
  return signedIn(
    deps,
    renewed.sealed,
    renewed.accessToken,
    keepSession(renewed.sealed),
  );
}

function isFresh(token: string, nowMs: number): boolean {
  const { exp, iat } = jwtClaims(token) ?? {};
  const now = nowMs / 1000;
  return (
    typeof exp === "number" &&
    exp - now > RENEW_BELOW_SECONDS &&
    (typeof iat !== "number" || now - iat < RENEW_AFTER_AGE_SECONDS)
  );
}

async function signedIn(
  deps: Deps,
  sealed: string,
  token: string,
  setCookie: string | null,
): Promise<Session> {
  const person = (await deps.port.person(sealed)) ?? {
    name: null,
    email: null,
  };
  return { status: "in", token, person, setCookie };
}

function redirect(to: string, cookies: string[]): Response {
  const headers = new Headers({
    location: to,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 302, headers });
}

export function startSignIn(port: AuthPort, state: string): Response {
  return redirect(port.authorizationUrl(state), [keepState(state)]);
}

export const SIGN_IN_FAILED = "/sign-in?failed=1";

/** WorkOS sends the person back here. */
export async function finishSignIn(
  req: Request,
  port: AuthPort,
): Promise<Response> {
  const query = new URL(req.url).searchParams;
  const expected = readCookie(req, STATE_COOKIE);
  const state = query.get("state");
  const code = query.get("code");
  // The state works once, whatever happens next.
  const failed = () => redirect(SIGN_IN_FAILED, [endState()]);
  if (!expected || !state || !sameText(expected, state)) return failed();
  if (query.has("error") || !code) return failed();
  const session = await port.exchangeCode(code);
  if (!session || session.sealed.length > MAX_COOKIE_VALUE) return failed();
  return redirect("/", [endState(), keepSession(session.sealed)]);
}

/** Signs out here at once, and tells WorkOS without making the person wait. */
export function signOut(
  req: Request,
  port: AuthPort,
  waitUntil: (work: Promise<unknown>) => void,
): Response {
  const sealed = readCookie(req, SESSION_COOKIE);
  if (sealed)
    waitUntil(
      port.revoke(sealed).catch(() =>
        // Their cookie is gone, but a copy works until its token runs out.
        console.error("sign-out: WorkOS did not end the session"),
      ),
    );
  const out = redirect("/sign-in", [endSession(), endState()]);
  // 303: the browser follows a form post with a GET.
  return new Response(null, { status: 303, headers: out.headers });
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let different = 0;
  for (let i = 0; i < a.length; i++)
    different |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return different === 0;
}
