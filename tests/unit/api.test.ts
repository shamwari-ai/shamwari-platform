import assert from "node:assert/strict";
import { test } from "node:test";

import {
  type Service,
  membersOf,
  myUsage,
  myWorkspaces,
  parseMembers,
  parseUsage,
  parseWorkspaces,
} from "../../src/lib/api.ts";

test("workspaces: only families and organisations with an id that is safe in an address", () => {
  const list = parseWorkspaces({
    workspaces: [
      {
        id: "f1",
        name: "  ",
        entity_type: "family",
        role: "guardian",
        pending: true,
      },
      { id: "o1", name: "Library", entity_type: "organization" },
      { id: "../f2", name: "x", entity_type: "family" },
      { id: "p1", name: "x", entity_type: "person" },
      null,
    ],
  });
  assert.deepEqual(list, [
    {
      id: "f1",
      name: "Unnamed family",
      kind: "family",
      role: "guardian",
      pending: true,
    },
    {
      id: "o1",
      name: "Library",
      kind: "organization",
      role: null,
      pending: false,
    },
  ]);
  assert.equal(parseWorkspaces({}), null);
});

test("members: a picture only from our own store, and no page after the last", () => {
  const page = parseMembers({
    data: [
      { name: "A", avatar_url: "javascript:alert(1)", pending: "yes" },
      { avatar_url: "https://profile-images.mukoko.com/a.png", is_me: true },
      { avatar_url: "https://img.test/a.png" },
      { avatar_url: "https://me:pw@profile-images.mukoko.com.img.test/a" },
    ],
    next_offset: null,
  });
  assert.equal(page?.members[0]?.avatarUrl, null);
  assert.equal(page?.members[0]?.pending, false);
  assert.equal(
    page?.members[1]?.avatarUrl,
    "https://profile-images.mukoko.com/a.png",
  );
  // Anywhere else would learn who opened the page.
  assert.equal(page?.members[2]?.avatarUrl, null);
  assert.equal(page?.members[3]?.avatarUrl, null);
  assert.equal(page?.next, null);
});

test("usage: a limit that cannot be read is not shown as a limit", () => {
  const good = {
    plan: null,
    windows: [{ window: "week", used: 1, limit: 2, resets_at: null }],
    models: [{ model: "m", answers: 1 }],
  };
  assert.ok(parseUsage(good));
  for (const change of [
    { limit: 0 },
    { used: -1 },
    { used: "1" },
    { resets_at: "soon" },
    { window: "day" },
  ])
    assert.equal(
      parseUsage({ ...good, windows: [{ ...good.windows[0], ...change }] }),
      null,
      JSON.stringify(change),
    );
  assert.equal(parseUsage({ ...good, windows: [] }), null);
});

const answering = (fetch: Service["fetch"]) => ({
  SERVERS_API: { fetch },
  GATEWAY: { fetch },
});

test("each refusal has its own reason, and a fault is never a sign-out", async () => {
  for (const [status, why] of [
    [401, "signed-out"],
    [403, "refused"],
    [404, "refused"],
    [429, "unavailable"],
    [500, "unavailable"],
  ] as const)
    assert.deepEqual(
      await myUsage(
        answering(async () => new Response("", { status })),
        "t",
      ),
      { ok: false, why },
    );
  const down = answering(async () => {
    throw new Error("down");
  });
  assert.deepEqual(await myWorkspaces(down, "t"), {
    ok: false,
    why: "unavailable",
  });
  const html = answering(async () => new Response("<html>"));
  assert.deepEqual(await myWorkspaces(html, "t"), {
    ok: false,
    why: "unavailable",
  });
});

test("the person's own sign-in is the only thing sent", async () => {
  let asked: [string, RequestInit?] | undefined;
  const env = answering(async (url, init) => {
    asked = [url, init];
    return Response.json({ data: [], next_offset: null });
  });
  await membersOf(env, "token", { kind: "family", id: "a/b" }, 50);
  assert.equal(
    asked?.[0],
    "https://servers-api/v1/family/a%2Fb/members?limit=50&offset=50",
  );
  assert.equal(asked?.[1]?.method, undefined);
  assert.deepEqual(asked?.[1]?.headers, {
    authorization: "Bearer token",
    accept: "application/json",
  });
});
