/**
 * What this site asks for, and from whom. Every call goes over a service
 * binding with the person's own sign-in, so it can only ever answer for them.
 * Nothing here holds a key, and nothing here writes.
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
}
export interface Member {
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
}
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

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : null;
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

const ID = /^[A-Za-z0-9_-]{1,128}$/;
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
    });
  }
  return mine;
}

export function parseMembers(body: unknown): MemberPage | null {
  const { data, next_offset: next } = record(body);
  if (!Array.isArray(data)) return null;
  return {
    members: data.map(record).map((m) => ({
      name: text(m.name),
      username: text(m.username),
      avatarUrl: httpsOnly(m.avatar_url),
      role: text(m.role),
      pending: m.pending === true,
      isMe: m.is_me === true,
    })),
    next: typeof next === "number" && next > 0 ? next : null,
  };
}

function httpsOnly(v: unknown): string | null {
  const url = text(v);
  return url && URL.canParse(url) && new URL(url).protocol === "https:"
    ? url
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
