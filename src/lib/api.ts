/**
 * What this site asks for, and from whom. Every call goes over a service
 * binding with the person's own sign-in, so it can only ever answer for them.
 * Nothing here holds a key. What a role allows is decided by the Servers API on
 * every call; the pages only leave out what it would refuse.
 */
export interface Service {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}
export interface ApiEnv {
  SERVERS_API: Service;
  GATEWAY: Service;
}

/** Why a section has nothing to show. Each page says it in words. */
export type Why = "signed-out" | "refused" | "unavailable";
export type Answer<T> = { ok: true; data: T } | { ok: false; why: Why };

export interface Workspace {
  id: string;
  name: string;
  kind: "family" | "organization";
  role: string | null;
  /** They were put in this family and have not agreed yet. */
  pending: boolean;
}
export interface Member {
  /** Only on the rows this person may change, and their own. */
  id: string | null;
  name: string | null;
  username: string | null;
  avatarUrl: string | null;
  role: string | null;
  /** Asked to join, and has not agreed yet. */
  pending: boolean;
  isMe: boolean;
}
export interface MemberPage {
  members: Member[];
  /** Where the next page starts. Null on the last one. */
  next: number | null;
  /** The roles this person may give here. Empty for anybody who manages nobody. */
  roles: string[];
}
/** An invitation nobody has answered yet. */
export interface Invite {
  id: string;
  role: string | null;
  expiresAt: string | null;
}
export interface SentInvite extends Invite {
  email: string;
}
export interface ReceivedInvite extends Invite {
  to: string;
}
/** A change is made, or it is not and this is why. */
export type Refusal =
  | Why
  | "last-manager"
  | "already-invited"
  | "already-member"
  | "not-an-email"
  | "too-many"
  | "ask-again"
  | "needs-guardian"
  | "own-invite"
  | "confirm-email"
  | "gone"
  | "changed";
export type Outcome = { ok: true } | { ok: false; why: Refusal };
export type UsageWindow = "seven_hours" | "week" | "month";
export interface Usage {
  /** Null when the gateway cannot tell which plan yet. */
  plan: string | null;
  windows: {
    window: UsageWindow;
    used: number;
    limit: number;
    resetsAt: string | null;
  }[];
  models: { model: string; answers: number }[];
}

const TIMEOUT_MS = 10_000;
export const MEMBERS_PER_PAGE = 50;

async function get<T>(
  service: Service,
  url: string,
  token: string,
  parse: (body: unknown) => T | null,
): Promise<Answer<T>> {
  try {
    const res = await service.fetch(url, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 401) return { ok: false, why: "signed-out" };
      if (res.status === 403 || res.status === 404)
        return { ok: false, why: "refused" };
      // The path has no query and no name in it that is not an id.
      console.error(
        "api: unexpected answer",
        res.status,
        new URL(url).pathname,
      );
      return { ok: false, why: "unavailable" };
    }
    const data = parse(await res.json());
    return data === null
      ? { ok: false, why: "unavailable" }
      : { ok: true, data };
  } catch {
    return { ok: false, why: "unavailable" };
  }
}

/** The Servers API's own codes. A code it adds later reads as its status does. */
const REFUSALS: Record<string, Refusal> = {
  last_founder: "last-manager",
  last_manager: "last-manager",
  last_manager_race: "changed",
  already_invited: "already-invited",
  already_member: "already-member",
  invalid_email: "not-an-email",
  too_many_open: "too-many",
  rate_limited: "too-many",
  inviter_lost_authority: "ask-again",
  stale_invite: "ask-again",
  guardian_consent_required: "needs-guardian",
  own_invite: "own-invite",
  email_not_verified: "confirm-email",
};

/** A family's refusals carry no code: its 400 is always about the last guardian. */
function refusalOf(status: number, code: unknown, path: string): Refusal {
  if (typeof code === "string" && Object.hasOwn(REFUSALS, code))
    return REFUSALS[code] as Refusal;
  if (path.startsWith("/v1/family/")) {
    if (status === 400) return "last-manager";
    // They were put in this family, so only a guardian of theirs can be missing.
    if (status === 403 && path.endsWith("/accept")) return "needs-guardian";
  }
  if (status === 401) return "signed-out";
  if (status === 403) return "refused";
  if (status === 404) return "gone";
  if (status === 409) return "changed";
  if (status === 429) return "too-many";
  return "unavailable";
}

async function send(
  env: ApiEnv,
  token: string,
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body?: Record<string, string>,
): Promise<Outcome> {
  try {
    const res = await env.SERVERS_API.fetch(SERVERS + path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(body && { "content-type": "application/json" }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      // An invitation's answer holds its secret link: it is dropped here.
      await res.body?.cancel();
      return { ok: true };
    }
    const problem = record(await res.json().catch(() => null));
    const why = refusalOf(res.status, problem.code, path);
    if (why === "unavailable")
      console.error("api: a change was not made", method, res.status);
    return { ok: false, why };
  } catch {
    return { ok: false, why: "unavailable" };
  }
}

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : null;
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const safeId = (v: unknown): string | null =>
  typeof v === "string" && ID.test(v) ? v : null;
const isRole = (v: unknown): v is string =>
  typeof v === "string" && /^[a-z][a-z_-]{0,39}$/.test(v);
const KIND_NAME = {
  family: "Unnamed family",
  organization: "Unnamed organisation",
};

export function parseWorkspaces(body: unknown): Workspace[] | null {
  const list = record(body).workspaces;
  if (!Array.isArray(list)) return null;
  const mine: Workspace[] = [];
  for (const item of list.map(record)) {
    const { id, entity_type: kind } = item;
    if (typeof id !== "string" || !ID.test(id)) continue;
    if (kind !== "family" && kind !== "organization") continue;
    mine.push({
      id,
      kind,
      name: text(item.name) ?? KIND_NAME[kind],
      role: text(item.role),
      pending: item.pending === true,
    });
  }
  return mine;
}

export function parseMembers(body: unknown): MemberPage | null {
  const { data, next_offset: next, roles } = record(body);
  if (!Array.isArray(data)) return null;
  return {
    roles: Array.isArray(roles) ? roles.filter(isRole) : [],
    members: data.map(record).map((m) => ({
      // A child can't leave a family, which would shed their guardian's say.
      id: m.is_me === true && m.role === "child" ? null : safeId(m.id),
      name: text(m.name),
      username: text(m.username),
      avatarUrl: picture(m.avatar_url),
      role: text(m.role),
      pending: m.pending === true,
      isMe: m.is_me === true,
    })),
    next: typeof next === "number" && next > 0 ? next : null,
  };
}

function parseInvites<T>(
  body: unknown,
  who: (row: Record<string, unknown>) => T | null,
): (Invite & T)[] | null {
  const { data } = record(body);
  if (!Array.isArray(data)) return null;
  return data.map(record).flatMap((row) => {
    const id = safeId(row._id);
    const extra = who(row);
    const expires = text(row.expiresAt);
    if (!id || !extra || row.status !== "pending") return [];
    return [
      {
        id,
        role: text(row.membershipRole),
        expiresAt:
          expires && !Number.isNaN(Date.parse(expires)) ? expires : null,
        ...extra,
      },
    ];
  });
}
export const parseSentInvites = (body: unknown): SentInvite[] | null =>
  parseInvites(body, (row) => {
    const email = text(row.email);
    return email ? { email } : null;
  });
export const parseReceivedInvites = (body: unknown): ReceivedInvite[] | null =>
  parseInvites(body, (row) => ({
    to: text(row.entityName) ?? "An organisation",
  }));

/**
 * Where uploaded profile pictures are kept. A picture is a free address that its
 * owner sets, so one from anywhere else would tell them who opened the page,
 * from where and when. Those people show their initials.
 */
export const PICTURES = "https://profile-images.mukoko.com";

function picture(v: unknown): string | null {
  const url = text(v);
  return url && URL.canParse(url) && new URL(url).origin === PICTURES
    ? new URL(url).href
    : null;
}

const WINDOWS: readonly unknown[] = ["seven_hours", "week", "month"];
const amount = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;

/** Null if any limit cannot be read: half a limit is worse than none. */
export function parseUsage(body: unknown): Usage | null {
  const { plan, windows, models } = record(body);
  if (plan !== null && typeof plan !== "string") return null;
  if (!Array.isArray(windows) || !windows.length || !Array.isArray(models))
    return null;
  const read: Usage = { plan, windows: [], models: [] };
  for (const w of windows.map(record)) {
    const { window, used, limit, resets_at: resetsAt } = w;
    if (!WINDOWS.includes(window) || !amount(used) || !amount(limit) || !limit)
      return null;
    if (
      resetsAt !== null &&
      (typeof resetsAt !== "string" || Number.isNaN(Date.parse(resetsAt)))
    )
      return null;
    read.windows.push({ window: window as UsageWindow, used, limit, resetsAt });
  }
  for (const { model, answers } of models.map(record)) {
    if (typeof model !== "string" || !amount(answers)) return null;
    read.models.push({ model, answers });
  }
  return read;
}

const SERVERS = "https://servers-api";

export const myWorkspaces = (env: ApiEnv, token: string) =>
  get(env.SERVERS_API, `${SERVERS}/v1/workspaces`, token, parseWorkspaces);

export const membersOf = (
  env: ApiEnv,
  token: string,
  { kind, id }: Pick<Workspace, "kind" | "id">,
  offset = 0,
) =>
  get(
    env.SERVERS_API,
    `${SERVERS}/v1/${kind}/${encodeURIComponent(id)}/members?limit=${MEMBERS_PER_PAGE}&offset=${offset}`,
    token,
    parseMembers,
  );

export const myUsage = (env: ApiEnv, token: string) =>
  get(env.GATEWAY, "https://gateway/v1/usage", token, parseUsage);

type Place = Pick<Workspace, "kind" | "id">;
const placePath = ({ kind, id }: Place) =>
  `/v1/${kind}/${encodeURIComponent(id)}`;
const memberPath = (place: Place, member: string) =>
  `${placePath(place)}/members/${encodeURIComponent(member)}`;

export const changeRole = (
  env: ApiEnv,
  token: string,
  place: Place,
  member: string,
  role: string,
) => send(env, token, "PATCH", memberPath(place, member), { role });

/** Taking yourself out is leaving. */
export const removeMember = (
  env: ApiEnv,
  token: string,
  place: Place,
  member: string,
) => send(env, token, "DELETE", memberPath(place, member));

export const joinFamily = (env: ApiEnv, token: string, family: string) =>
  send(
    env,
    token,
    "POST",
    `${placePath({ kind: "family", id: family })}/accept`,
  );

const ORGANIZATION = "/v1/organization";

export const invitesSent = (env: ApiEnv, token: string, id: string) =>
  get(
    env.SERVERS_API,
    `${SERVERS}${ORGANIZATION}/${encodeURIComponent(id)}/invites`,
    token,
    parseSentInvites,
  );

export const invitesReceived = (env: ApiEnv, token: string) =>
  get(
    env.SERVERS_API,
    `${SERVERS}${ORGANIZATION}/invites/mine`,
    token,
    parseReceivedInvites,
  );

export const invite = (
  env: ApiEnv,
  token: string,
  id: string,
  email: string,
  role: string,
) =>
  send(
    env,
    token,
    "POST",
    `${ORGANIZATION}/${encodeURIComponent(id)}/invites`,
    { email, role },
  );

export const cancelInvite = (
  env: ApiEnv,
  token: string,
  id: string,
  inviteId: string,
) =>
  send(
    env,
    token,
    "DELETE",
    `${ORGANIZATION}/${encodeURIComponent(id)}/invites/${encodeURIComponent(inviteId)}`,
  );

export const acceptInvite = (env: ApiEnv, token: string, inviteId: string) =>
  send(env, token, "POST", `${ORGANIZATION}/invites/accept`, {
    invite_id: inviteId,
  });
