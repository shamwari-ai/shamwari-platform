import { WorkOS } from "@workos-inc/node";

import type { SessionRefresh } from "./refresh-do.ts";
import {
  jwtClaims,
  type AuthPort,
  type CheckResult,
  type Deps,
  type RefreshResult,
} from "./session.ts";

/**
 * The only file that talks to WorkOS. Sealing, refreshing and checking tokens
 * are the WorkOS SDK's own; nothing here invents any of it.
 */
export type Secret = string | { get(): Promise<string> };

export interface AuthEnv {
  WORKOS_CLIENT_ID: string;
  WORKOS_REDIRECT_URI: string;
  /** Secret, from the Secrets Store. */
  WORKOS_API_KEY: Secret;
  /** Secret, from the Secrets Store: seals the cookie. */
  COOKIE_PASSWORD: Secret;
  SESSION_REFRESH: {
    idFromName(name: string): unknown;
    get(id: unknown): Pick<SessionRefresh, "fetch">;
  };
}

export type Port = AuthPort & {
  refresh(sealed: string): Promise<RefreshResult>;
};

const read = async (s: Secret | undefined) =>
  typeof s === "string" ? s : await s?.get();

/** Why a call failed, for the logs. Never a code, a state, a cookie, a token or a key. */
function reason(err: unknown): string {
  if (!(err instanceof Error)) return "unknown error";
  const { name, status, code } = err as Error & {
    status?: unknown;
    code?: unknown;
  };
  return [name, status, code]
    .filter((v) => typeof v === "string" || typeof v === "number")
    .join(" | ")
    .slice(0, 200);
}

/**
 * This site's own sealing key. The app seals its cookies with the same secret,
 * so sealing with it as it is would make a cookie from either site work on the
 * other, and a cookie from here must never open anybody's chats.
 */
async function sealingKey(secret: string): Promise<string> {
  const text = (s: string) => new TextEncoder().encode(s);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(),
      info: text("admin.shamwari.ai session cookie v1"),
    },
    await crypto.subtle.importKey("raw", text(secret), "HKDF", false, [
      "deriveBits",
    ]),
    256,
  );
  return Array.from(new Uint8Array(bits), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

let made: Port | null = null;

/**
 * Made once for each running copy of the Worker, so that WorkOS's public keys
 * are fetched once and not for every page. A missing setting is a fault (500),
 * never a silent "signed out".
 */
export async function makePort(env: AuthEnv): Promise<Port> {
  made ??= await buildPort(env);
  return made;
}

async function buildPort(env: AuthEnv): Promise<Port> {
  const clientId = env.WORKOS_CLIENT_ID;
  const redirectUri = env.WORKOS_REDIRECT_URI;
  const [apiKey, cookiePassword] = await Promise.all([
    read(env.WORKOS_API_KEY),
    read(env.COOKIE_PASSWORD),
  ]);
  if (
    !clientId ||
    !redirectUri ||
    !apiKey ||
    (cookiePassword ?? "").length < 32
  )
    throw new Error("sign-in is not configured");
  const password = await sealingKey(cookiePassword as string);
  const um = new WorkOS(apiKey, { clientId }).userManagement;
  const load = (sealed: string) =>
    um.loadSealedSession({ sessionData: sealed, cookiePassword: password });
  const open = (sealed: string) =>
    um.getSessionFromCookie({ sessionData: sealed, cookiePassword: password });
  /** The session's id, whether or not its access token has expired. */
  const sidOf = async (sealed: string): Promise<string | null> => {
    const data = await open(sealed);
    const sid = data ? jwtClaims(data.accessToken)?.sid : null;
    return typeof sid === "string" && sid ? sid : null;
  };

  return {
    authorizationUrl: (state) =>
      um.getAuthorizationUrl({
        provider: "authkit",
        clientId,
        redirectUri,
        state,
      }),

    async exchangeCode(code) {
      try {
        const { sealedSession } = await um.authenticateWithCode({
          clientId,
          code,
          session: { sealSession: true, cookiePassword: password },
        });
        return sealedSession ? { sealed: sealedSession } : null;
      } catch (err) {
        console.error("sign-in: the code was not accepted:", reason(err));
        return null;
      }
    },

    async check(sealed): Promise<CheckResult> {
      try {
        const a = await load(sealed).authenticate();
        if (a.authenticated)
          return {
            status: "valid",
            accessToken: a.accessToken,
            sid: a.sessionId,
          };
        // An expired token fails as invalid_jwt: the ordinary time to renew.
        const sid = a.reason === "invalid_jwt" ? await sidOf(sealed) : null;
        return sid ? { status: "expired", sid } : { status: "invalid" };
      } catch (err) {
        // The SDK answers a bad cookie, it does not throw. So this is our fault.
        console.error("sign-in: could not check a session:", reason(err));
        return { status: "unavailable" };
      }
    },

    async refresh(sealed): Promise<RefreshResult> {
      try {
        const r = await load(sealed).refresh({ cookiePassword: password });
        if (!r.authenticated)
          return r.retryable
            ? { status: "retry", retryAfter: r.retryAfter }
            : { status: "denied" };
        return r.sealedSession && r.session?.accessToken
          ? {
              status: "ok",
              sealed: r.sealedSession,
              accessToken: r.session.accessToken,
            }
          : { status: "retry" };
      } catch (err) {
        console.error("sign-in: could not renew a session:", reason(err));
        return { status: "retry" };
      }
    },

    async person(sealed) {
      try {
        const user = (await open(sealed))?.user;
        if (!user) return null;
        const name = [user.firstName, user.lastName]
          .map((part) => part?.trim())
          .filter(Boolean)
          .join(" ");
        return { name: name || null, email: user.email || null };
      } catch {
        return null;
      }
    },

    async revoke(sealed) {
      const sid = await sidOf(sealed);
      if (sid) await um.revokeSession({ sessionId: sid });
    },
  };
}

/** What readSession needs, with every renewal going through the Durable Object. */
export function depsOf(env: AuthEnv, port: Port): Deps {
  return {
    port,
    now: Date.now,
    async refresh(sid, sealed) {
      const ns = env.SESSION_REFRESH;
      const res = await ns.get(ns.idFromName(sid)).fetch(
        new Request("https://session/refresh", {
          method: "POST",
          body: JSON.stringify({ sealed }),
        }),
      );
      return res.ok
        ? ((await res.json()) as RefreshResult)
        : { status: "retry" };
    },
  };
}
