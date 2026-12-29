import assert from "node:assert/strict";
import { test } from "node:test";

import { isCrossSitePost } from "../../src/lib/origin.ts";
import { at, chosen } from "../../src/lib/places.ts";
import { safeBack } from "../../src/lib/preferences.ts";
import {
  memberName,
  modelName,
  percentUsed,
  roleName,
  whatIsLeft,
  when,
} from "../../src/lib/words.ts";

test("what is left is never overstated, and never reads as used up early", () => {
  assert.equal(percentUsed({ used: 999, limit: 1000 }), 99);
  assert.equal(percentUsed({ used: 2000, limit: 1000 }), 100);
  assert.equal(whatIsLeft({ used: 10, limit: 10 }), "Nothing left for now");
  assert.equal(
    whatIsLeft({ used: 0, limit: 3_999 }),
    "Less than one full answer left",
  );
  assert.equal(
    whatIsLeft({ used: 0, limit: 7_999 }),
    "About 1 full answer left",
  );
  assert.equal(
    whatIsLeft({ used: 0, limit: 8_000_000 }),
    "About 2,000 full answers left",
  );
});

test("names and roles in words", () => {
  const nobody = {
    id: null,
    name: null,
    username: null,
    avatarUrl: null,
    role: null,
    pending: false,
    isMe: false,
  };
  assert.equal(memberName({ ...nobody, username: "rudo" }), "@rudo");
  assert.equal(memberName(nobody), "Private profile");
  assert.equal(memberName({ ...nobody, pending: true }), "Someone invited");
  assert.equal(roleName("org-admin"), "Org admin");
  assert.equal(roleName(null), "Member");
  assert.equal(modelName("@cf/zai-org/glm-5.3"), "glm-5.3");
  assert.match(when("2026-12-29T09:30:00Z"), /29 Dec.*11:30/);
  assert.match(when("2026-12-29T09:30:00Z", "Not/AZone"), /11:30/);
});

test("a family the person is not in is never the one chosen", () => {
  const mine = [
    {
      id: "z",
      name: "Z",
      kind: "family" as const,
      role: null,
      pending: true,
    },
    { id: "a", name: "A", kind: "family" as const, role: null, pending: false },
    {
      id: "b",
      name: "B",
      kind: "organization" as const,
      role: null,
      pending: false,
    },
  ];
  // Not one somebody put them in and they have not agreed to.
  assert.equal(chosen(mine, null)?.id, "a");
  assert.equal(chosen(mine.slice(0, 1), null)?.id, "z");
  assert.equal(chosen(mine, "b")?.id, "b");
  assert.equal(chosen(mine, "c"), null);
  assert.equal(chosen([], null), null);
  assert.equal(at("/people", mine[2] ?? null), "/people?in=b");
});

test("back is always a page of this site", () => {
  const here = "https://admin.shamwari.ai";
  assert.equal(safeBack("/people?in=a#x", here), "/people?in=a");
  for (const bad of ["//evil.test", "/\\evil.test", "https://evil.test", 1])
    assert.equal(safeBack(bad, here), "/");
});

test("a post with no origin, or another one, is refused", () => {
  const url = new URL("https://admin.shamwari.ai/auth/logout");
  const from = (origin?: string, method = "POST") =>
    isCrossSitePost(
      new Request(url, { method, headers: origin ? { origin } : {} }),
      url,
    );
  assert.equal(from("https://admin.shamwari.ai"), false);
  assert.equal(from(), true);
  assert.equal(from("null"), true);
  assert.equal(from("https://shamwari.ai"), true);
  assert.equal(from(undefined, "GET"), false);
});
