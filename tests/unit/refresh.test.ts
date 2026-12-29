import assert from "node:assert/strict";
import { test } from "node:test";

import { SessionRefresh } from "../../src/auth/refresh-do.ts";

test("a finished renewal is kept for a minute, then deleted", async () => {
  const kept = new Map<string, unknown>();
  let due = 0;
  const storage = {
    get: async (key: string) => kept.get(key),
    put: async (key: string, value: unknown) => void kept.set(key, value),
    setAlarm: async (at: number) => {
      due = at;
    },
    deleteAll: async () => kept.clear(),
  };
  const port = {
    refresh: async () => ({ status: "ok", sealed: "new", accessToken: "t" }),
  };
  const it = new SessionRefresh(
    { storage },
    {} as never,
    async () => port as never,
  );
  const before = Date.now();
  await it.fetch(
    new Request("https://session/refresh", {
      method: "POST",
      body: JSON.stringify({ sealed: "old" }),
    }),
  );
  assert.equal(kept.size, 1);
  assert.ok(due > before + 30_000 && due <= Date.now() + 60_000);
  await it.alarm();
  assert.equal(kept.size, 0);
});
