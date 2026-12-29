/**
 * The built Worker, exactly as it is deployed, with everything behind it
 * replaced: a fake WorkOS, Servers API and gateway. Nothing leaves this machine.
 * Every person and place here is made up.
 */
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";

const OUT = new URL(
  "../../.cloudflare/output/v1/workers/default/",
  import.meta.url,
).pathname;
const CLIENT = "client_test";
const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const JWK = {
  ...publicKey.export({ format: "jwk" }),
  kid: "k1",
  alg: "RS256",
  use: "sig",
};

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
export function accessToken(claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: "RS256", kid: "k1", typ: "JWT" })}.${b64({
    iss: `https://api.workos.com/user_management/${CLIENT}`,
    sub: "user_tariro",
    sid: `session_${randomUUID()}`,
    client_id: CLIENT,
    iat: now,
    auth_time: now,
    exp: now + 3600,
    ...claims,
  })}`;
  return `${body}.${createSign("RSA-SHA256").update(body).sign(privateKey, "base64url")}`;
}

const member = (name, username, role, more = {}) => ({
  id: username && `per-${username}`,
  name,
  username,
  avatar_url: null,
  role,
  pending: false,
  is_me: false,
  ...more,
});
/** What the fakes answer. A test changes it, then puts it back with `reset()`. */
const DEFAULTS = () => ({
  workspaces: [
    { id: "fam-moyo", name: "Moyo", entity_type: "family", role: "guardian" },
    {
      id: "ent-library",
      name: "Mbare Community Library",
      entity_type: "organization",
      role: "manager",
    },
    {
      id: "fam-dube",
      name: "Dube",
      entity_type: "family",
      role: "member",
      pending: true,
    },
  ],
  members: {
    "/v1/family/fam-moyo/members": [
      member("Tariro Moyo", "tariro", "guardian", { is_me: true }),
      member("Farai Moyo", "farai", "parent"),
      member("Rudo Moyo", "rudo", "child"),
      member(null, null, "member", { pending: true }),
    ],
    "/v1/organization/ent-library/members": [
      member("Tariro Moyo", "tariro", "manager", { is_me: true }),
      member("Nyasha Chikowore", "nyasha", "owner"),
      member(null, null, "member"),
    ],
  },
  /** What the viewer may give, by place. None: they manage nobody. */
  roles: {
    "fam-moyo": ["guardian", "parent", "child", "member"],
    "ent-library": ["admin", "manager", "member"],
  },
  sent: [
    {
      _id: "inv-1",
      email: "chipo@example.test",
      membershipRole: "member",
      status: "pending",
      expiresAt: "2027-01-05T08:00:00Z",
    },
  ],
  received: [
    {
      _id: "inv-9",
      entityName: "Harare Choir",
      membershipRole: "contributor",
      status: "pending",
      expiresAt: "2027-01-05T08:00:00Z",
    },
  ],
  /** `[status, code]` that answers the next change. */
  refuse: null,
  next: null,
  usage: {
    plan: "plus",
    windows: [
      {
        window: "seven_hours",
        used: 61_000,
        limit: 200_000,
        resets_at: "2026-12-29T09:30:00Z",
      },
      {
        window: "week",
        used: 340_000,
        limit: 1_500_000,
        resets_at: "2027-01-03T22:00:00Z",
      },
      { window: "month", used: 910_000, limit: 4_000_000, resets_at: null },
    ],
    models: [
      { model: "@cf/zai-org/glm-5.3", answers: 142, tokens: 700_000 },
      { model: "@cf/moonshotai/kimi-k2.6", answers: 1, tokens: 3_000 },
    ],
  },
  /** A status that replaces the answer, by path. */
  status: {},
  /** The claims of the next access token WorkOS gives out. */
  claims: {},
  refresh: "ok",
});

/** The secret the Worker is given. The app seals its own cookies with it. */
export const SECRET = "for-tests-only-and-at-least-32-characters";

export async function start(port = 0) {
  const state = DEFAULTS();
  /** Every call made to the fakes, to check what was asked and with what. */
  const calls = [];
  const note = (to, req) => {
    const url = new URL(req.url);
    calls.push({
      to,
      method: req.method,
      path: url.pathname,
      query: url.search,
      authorization: req.headers.get("authorization"),
      headers: [...req.headers.keys()],
    });
    return url;
  };
  const answer = (path, body) =>
    state.status[path]
      ? new Response("{}", { status: state.status[path] })
      : Response.json(body);

  const servers = async (req) => {
    const { pathname } = note("servers", req);
    if (req.method !== "GET") {
      calls.at(-1).body = await req.text();
      if (state.refuse) {
        const [status, code] = state.refuse;
        return Response.json({ status, code, detail: "no" }, { status });
      }
      return Response.json({
        data: {},
        token: "secret-link-token",
        delivery: "not_sent",
      });
    }
    if (pathname === "/v1/organization/invites/mine")
      return answer(pathname, { data: state.received });
    if (/^\/v1\/organization\/[^/]+\/invites$/.test(pathname))
      return answer(pathname, { data: state.sent });
    if (pathname === "/v1/workspaces")
      return answer(pathname, { workspaces: state.workspaces });
    const data = state.members[pathname];
    return data
      ? answer(pathname, {
          data,
          next_offset: state.next,
          roles: state.roles[pathname.split("/")[3]] ?? [],
        })
      : new Response("{}", { status: 403 });
  };
  const gateway = (req) => {
    const { pathname } = note("gateway", req);
    return answer(pathname, state.usage);
  };
  const workos = async (req) => {
    const { pathname } = note("workos", req);
    if (pathname.startsWith("/sso/jwks/"))
      return Response.json({ keys: [JWK] });
    if (pathname === "/user_management/authenticate") {
      const body = await req.json();
      const renewing = body.grant_type === "refresh_token";
      if (renewing && state.refresh === "down")
        return new Response("{}", { status: 503 });
      if ((renewing && state.refresh === "denied") || body.code === "bad")
        return Response.json(
          { error: "invalid_grant", error_description: "no" },
          { status: 400 },
        );
      return Response.json({
        user: {
          object: "user",
          id: "user_tariro",
          email: "tariro@example.test",
          first_name: "Tariro",
          last_name: "Moyo",
          email_verified: true,
          profile_picture_url: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
        organization_id: null,
        access_token: accessToken(renewing ? {} : state.claims),
        refresh_token: `refresh_${calls.length}`,
        authentication_method: "Password",
      });
    }
    return Response.json({});
  };

  const bundle = join(OUT, "bundle");
  const modules = readdirSync(bundle, { recursive: true })
    .filter((f) => f.endsWith(".mjs"))
    .sort((a, b) => Number(b === "entry.mjs") - Number(a === "entry.mjs"))
    .map((f) => ({ type: "ESModule", path: join(bundle, f) }));
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      port,
      host: "127.0.0.1",
      workers: [
        {
          name: "shamwari-admin",
          compatibilityDate: "2026-10-01",
          compatibilityFlags: ["nodejs_compat"],
          modules,
          modulesRoot: bundle,
          assets: {
            directory: join(OUT, "assets"),
            binding: "ASSETS",
            routerConfig: { has_user_worker: true },
          },
          durableObjects: {
            SESSION_REFRESH: { className: "SessionRefresh", useSQLite: true },
          },
          bindings: {
            WORKOS_CLIENT_ID: CLIENT,
            WORKOS_REDIRECT_URI: "https://admin.shamwari.ai/callback",
            WORKOS_API_KEY: "test",
            COOKIE_PASSWORD: SECRET,
          },
          ratelimits: {
            PAGE_LIMIT: {
              namespace_id: "1",
              simple: { limit: 120, period: 60 },
            },
          },
          serviceBindings: { SERVERS_API: servers, GATEWAY: gateway },
          outboundService: workos,
        },
      ],
    }),
  );
  const base = `http://localhost:${new URL(await mf.ready).port}`;
  return {
    base,
    state,
    calls,
    reset() {
      for (const key of Object.keys(state)) delete state[key];
      Object.assign(state, DEFAULTS());
      calls.length = 0;
    },
    stop: () => mf.dispose(),
  };
}

/** A browser as far as cookies go: it keeps them, and follows nothing by itself. */
export class Visitor {
  jar = new Map();
  constructor(base) {
    this.base = base;
  }
  async go(
    path,
    {
      form,
      headers = {},
      method = form ? "POST" : "GET",
      origin = this.base,
    } = {},
  ) {
    const res = await fetch(new URL(path, this.base), {
      method,
      redirect: "manual",
      headers: {
        cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(origin && method !== "GET" ? { origin } : {}),
        ...headers,
      },
      body: form && new URLSearchParams(form),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...rest] = line.split(";");
      const at = pair.indexOf("=");
      if (rest.some((a) => /max-age=0\b/i.test(a)) || at === pair.length - 1)
        this.jar.delete(pair.slice(0, at));
      else this.jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return {
      status: res.status,
      headers: res.headers,
      location: res.headers.get("location"),
      text: await res.text(),
    };
  }
  async signIn(code = "good") {
    const out = await this.go("/auth/login");
    const state = new URL(out.location).searchParams.get("state");
    return this.go(`/callback?code=${code}&state=${state}`);
  }
}
