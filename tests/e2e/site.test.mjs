import assert from "node:assert/strict";
import { hkdfSync } from "node:crypto";
import { after, afterEach, before, describe, test } from "node:test";

import { defaults, seal } from "iron-webcrypto";

import { SECRET, Visitor, accessToken, start } from "./stack.mjs";

let site;
before(async () => {
  site = await start();
});
after(() => site.stop());
afterEach(() => site.reset());

const signedIn = async () => {
  const v = new Visitor(site.base);
  const back = await v.signIn();
  assert.equal(back.location, "/");
  site.calls.length = 0;
  return v;
};
const SESSION = "__Host-shamwari_admin";

describe("signing in", () => {
  test("nobody sees a page without a sign-in, and nothing is asked for", async () => {
    for (const path of [
      "/",
      "/people",
      "/usage",
      "/people?in=fam-moyo",
      "/nothing-here",
    ]) {
      const r = await new Visitor(site.base).go(path);
      assert.equal(r.status, 302, path);
      assert.equal(r.location, "/sign-in", path);
    }
    assert.deepEqual(
      site.calls.filter((c) => c.to !== "workos"),
      [],
    );
  });

  test("the state must be the one this browser was given, and works once", async () => {
    const v = new Visitor(site.base);
    for (const path of [
      "/callback",
      "/callback?code=good",
      "/callback?code=good&state=made-up",
    ])
      assert.equal((await v.go(path)).location, "/sign-in?failed=1", path);

    const login = await v.go("/auth/login");
    const state = new URL(login.location).searchParams.get("state");
    assert.match(state, /^[0-9a-f]{64}$/);
    // Another browser holding the same address gets nowhere.
    assert.equal(
      (await new Visitor(site.base).go(`/callback?code=good&state=${state}`))
        .location,
      "/sign-in?failed=1",
    );
    assert.equal(
      (await v.go(`/callback?code=good&state=${state}`)).location,
      "/",
    );
    assert.equal(
      (await v.go(`/callback?code=good&state=${state}`)).location,
      "/sign-in?failed=1",
    );
  });

  test("a refused code is a failed sign-in, said in words", async () => {
    const v = new Visitor(site.base);
    assert.equal((await v.signIn("bad")).location, "/sign-in?failed=1");
    assert.match(
      (await v.go("/sign-in?failed=1")).text,
      /didn&#39;t finish|didn't finish/,
    );
  });

  test("the cookie is sealed, and no token or cookie ever reaches a page", async () => {
    const v = new Visitor(site.base);
    const back = await v.signIn();
    const cookie = back.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${SESSION}=`) && !/max-age=0\b/i.test(c));
    for (const part of ["Path=/", "HttpOnly", "Secure", "SameSite=Lax"])
      assert.ok(cookie.includes(part), part);
    assert.doesNotMatch(cookie, /Domain|eyJ/);
    for (const path of ["/", "/people", "/usage"]) {
      const { text } = await v.go(path);
      assert.doesNotMatch(text, /eyJ|refresh_\d|Bearer/, path);
      assert.ok(!text.includes(v.jar.get(SESSION)), path);
    }
  });

  test("a cookie that is not ours is a sign-out, not a fault", async () => {
    const v = new Visitor(site.base);
    v.jar.set(SESSION, "made-up");
    assert.equal((await v.go("/")).location, "/sign-in");
    assert.ok(!v.jar.has(SESSION));
  });

  test("a sign-in that is due is renewed, and pages opened together renew it once", async () => {
    site.state.claims = {
      iat: 1,
      exp: Math.floor(Date.now() / 1000) - 5,
      sid: "session_together",
    };
    const v = await signedIn();
    const old = v.jar.get(SESSION);
    const same = () => {
      const tab = new Visitor(site.base);
      tab.jar.set(SESSION, old);
      return tab.go("/");
    };
    const pages = await Promise.all([same(), same(), same()]);
    assert.deepEqual(
      pages.map((p) => p.status),
      [200, 200, 200],
    );
    assert.equal(
      site.calls.filter((c) => c.path === "/user_management/authenticate")
        .length,
      1,
    );
    await v.go("/");
    assert.notEqual(v.jar.get(SESSION), old);
  });

  test("WorkOS being down is not a sign-out, and its refusal is", async () => {
    site.state.claims = { iat: 1, exp: 2, sid: "session_down" };
    const v = await signedIn();
    site.state.refresh = "down";
    const down = await v.go("/");
    assert.equal(down.status, 503);
    assert.match(down.text, /still signed in/);
    assert.ok(v.jar.has(SESSION));
    site.state.refresh = "denied";
    assert.equal((await v.go("/")).location, "/sign-in");
    assert.ok(!v.jar.has(SESSION));
  });

  test("signing out needs a press on this site, and ends the session", async () => {
    const v = await signedIn();
    assert.equal(
      (
        await v.go("/auth/logout", {
          form: {},
          origin: "https://elsewhere.test",
        })
      ).status,
      403,
    );
    assert.equal(
      (await v.go("/auth/logout", { form: {}, origin: null })).status,
      403,
    );
    assert.ok(v.jar.has(SESSION));
    assert.notEqual((await v.go("/auth/logout")).status, 303);
    assert.ok(v.jar.has(SESSION));
    const out = await v.go("/auth/logout", { form: {} });
    assert.deepEqual([out.status, out.location], [303, "/sign-in"]);
    assert.ok(!v.jar.has(SESSION));
  });
});

describe("what the security review asked for", () => {
  test("the app's cookie opens nothing here, though both start from one secret", async () => {
    const key = Buffer.from(
      hkdfSync("sha256", SECRET, "", "admin.shamwari.ai session cookie v1", 32),
    ).toString("hex");
    const session = {
      accessToken: accessToken(),
      refreshToken: "r",
      user: { id: "user_tariro", email: "tariro@example.test" },
    };
    const open = async (password) => {
      const v = new Visitor(site.base);
      const sealed = await seal(
        crypto,
        session,
        { id: "1", secret: password },
        defaults,
      );
      v.jar.set(SESSION, `${sealed}~2`);
      return (await v.go("/")).status;
    };
    assert.equal(await open(key), 200, "the control: our own key");
    assert.equal(await open(SECRET), 302);
  });

  test("a picture kept elsewhere is never loaded, and nobody can pass for you", async () => {
    const family = site.state.members["/v1/family/fam-moyo/members"];
    family[1].avatar_url = "https://tracker.test/p.png";
    family[1].name = "Tariro Moyo (you)";
    family[2].avatar_url = "https://profile-images.mukoko.com/rudo.webp";
    const v = await signedIn();
    const r = await v.go("/people");
    assert.doesNotMatch(r.text, /tracker\.test/);
    assert.match(
      r.text,
      /src="https:\/\/profile-images\.mukoko\.com\/rudo\.webp"/,
    );
    assert.match(
      r.headers.get("content-security-policy"),
      /img-src 'self' data: https:\/\/profile-images\.mukoko\.com;/,
    );
    assert.equal(r.text.match(/You, @/g).length, 1);
  });

  test("WorkOS's keys are fetched once, not for every page", async () => {
    const v = await signedIn();
    await v.go("/");
    site.calls.length = 0;
    await v.go("/");
    await v.go("/people");
    assert.deepEqual(
      site.calls.filter((c) => c.to === "workos").map((c) => c.path),
      [],
    );
  });

  test("one person can't use up what everybody shares", async () => {
    site.state.claims = { sid: "session_fast" };
    const v = await signedIn();
    let last;
    for (let i = 0; i < 130 && last?.status !== 429; i++)
      last = await v.go("/usage");
    assert.equal(last.status, 429);
    assert.equal(last.headers.get("retry-after"), "60");
    site.calls.length = 0;
    await v.go("/");
    assert.deepEqual(site.calls, []);
    // Somebody else is not held up.
    site.state.claims = { sid: "session_other" };
    assert.equal((await (await signedIn()).go("/")).status, 200);
    // A sign-in that names no session couldn't be counted, and isn't let in.
    site.state.claims = { sid: undefined };
    assert.equal((await (await signedIn()).go("/")).status, 302);
  });
});

describe("what is asked for", () => {
  test("opening a page only reads, only with the person's own sign-in, and no other header of theirs", async () => {
    const v = await signedIn();
    for (const path of [
      "/",
      "/people",
      "/people/change?in=fam-moyo&who=per-farai",
      "/people/invite?in=ent-library",
      "/usage",
      "/?in=ent-library",
    ])
      await v.go(path, {
        headers: { "x-nyuchi-person": "somebody-else", "x-api-key": "k" },
      });
    const asked = site.calls.filter((c) => c.to !== "workos");
    assert.ok(asked.length >= 4);
    for (const c of asked) {
      assert.equal(c.method, "GET");
      assert.match(c.authorization, /^Bearer eyJ/);
      assert.ok(
        !c.headers.some((h) =>
          ["cookie", "x-api-key", "x-nyuchi-person"].includes(h),
        ),
        c.headers.join(),
      );
    }
  });

  test("a family the person is not in is never asked about", async () => {
    const v = await signedIn();
    for (const id of [
      "fam-other",
      "../../workspaces",
      "fam-moyo/../x",
      "%2e%2e",
    ]) {
      for (const page of ["/", "/people"]) {
        site.calls.length = 0;
        const r = await v.go(`${page}?in=${encodeURIComponent(id)}`);
        assert.equal(r.status, 404, id);
        assert.match(r.text, /not in that family or organisation/);
        const asked = site.calls.filter((c) => c.to !== "workos");
        // Neither names a family: both are about the person.
        for (const { path } of asked)
          assert.match(
            path,
            /^\/v1\/(workspaces|organization\/invites\/mine)$/,
          );
      }
    }
  });
});

describe("the pages", () => {
  test("Overview: each family and organisation, and the person's role in it", async () => {
    const v = await signedIn();
    const { status, text } = await v.go("/");
    assert.equal(status, 200);
    for (const words of [
      "Moyo",
      "Mbare Community Library",
      "Dube",
      "Guardian",
      "Manager",
      "Showing now",
    ])
      assert.ok(text.includes(words), words);
    assert.match(
      (await v.go("/?in=ent-library")).text,
      /<h1[^>]*>Mbare Community Library/,
    );
  });

  test("People: who is in it, who was invited, and nobody named who chose not to be", async () => {
    const v = await signedIn();
    const family = (await v.go("/people")).text;
    for (const words of [
      "You, @tariro",
      "@farai",
      "Child",
      "Someone invited",
      "Invited",
    ])
      assert.ok(family.includes(words), words);
    assert.match(
      (await v.go("/people?in=ent-library")).text,
      /Private profile/,
    );
  });

  test("People: a long list goes on to its next page", async () => {
    site.state.next = 50;
    const v = await signedIn();
    assert.match(
      (await v.go("/people")).text,
      /in=fam-moyo&(amp;|#38;)?from=50/,
    );
    await v.go("/people?in=fam-moyo&from=50");
    assert.equal(site.calls.at(-1).query, "?limit=50&offset=50");
    assert.match((await v.go("/")).text, /3 or more/);
  });

  test("an invitation not accepted yet says where to accept it", async () => {
    const v = await signedIn();
    assert.match((await v.go("/people?in=fam-dube")).text, /Join this family/);
  });

  test("Usage: the plan, what is left, and nothing about what was asked", async () => {
    const { text } = await (await signedIn()).go("/usage");
    for (const words of [
      "Mukoko Plus",
      "About 34 full answers left",
      "30% used",
      "glm-5.3",
      "142 answers",
      "1 answer",
    ])
      assert.ok(text.replace(/\s+/g, " ").includes(words), words);
  });

  test("names are shown as text, never as markup", async () => {
    site.state.workspaces[0].name = `"><img src=x onerror=alert(1)>`;
    site.state.members["/v1/family/fam-moyo/members"][1].name =
      "<script>alert(1)</script>";
    const v = await signedIn();
    for (const path of ["/", "/people"]) {
      // `<` is harmless inside a quoted value, so look at what is outside them.
      const outside = (await v.go(path)).text.replace(/="[^"]*"/g, "");
      assert.doesNotMatch(outside, /<img src=x|<script>alert/);
      assert.match(outside, /&lt;img src=x/);
    }
  });

  test("one part failing leaves the rest standing", async () => {
    const v = await signedIn();
    site.state.status["/v1/family/fam-moyo/members"] = 503;
    const overview = await v.go("/");
    assert.equal(overview.status, 200);
    assert.match(overview.text, /Try again/);
    assert.match(overview.text, /Mbare Community Library/);
    site.state.status = { "/v1/workspaces": 503 };
    const usage = await v.go("/usage");
    assert.equal(usage.status, 200);
    assert.match(usage.text, /Mukoko Plus/);
    site.state.status = { "/v1/usage": 500 };
    assert.match((await v.go("/usage")).text, /Try again/);
  });

  test("nobody's family yet: it says what to do", async () => {
    site.state.workspaces = [];
    const v = await signedIn();
    assert.match((await v.go("/")).text, /not in a family or organisation yet/);
    assert.equal((await v.go("/people")).status, 200);
  });
});

describe("changes", () => {
  const changes = () =>
    site.calls.filter((c) => c.to === "servers" && c.method !== "GET");
  const FARAI = "/people/change?in=fam-moyo&who=per-farai";
  const INVITE = "/people/invite?in=ent-library";

  test("a role: one call, on that person, and the page says it is done", async () => {
    const v = await signedIn();
    assert.match((await v.go(FARAI)).text, /Save role/);
    const r = await v.go(FARAI, { form: { do: "role", role: "guardian" } });
    assert.deepEqual(
      [r.status, r.location],
      [303, "/people?in=fam-moyo&done=role"],
    );
    const [c, ...more] = changes();
    assert.equal(more.length, 0);
    assert.deepEqual(
      [c.method, c.path, c.body],
      ["PATCH", "/v1/family/fam-moyo/members/per-farai", '{"role":"guardian"}'],
    );
    assert.match(c.authorization, /^Bearer eyJ/);
    assert.match((await v.go(r.location)).text, /The role is changed/);
  });

  test("a role nobody offered is refused here, and never sent", async () => {
    const v = await signedIn();
    const r = await v.go(FARAI, { form: { do: "role", role: "owner" } });
    assert.equal(r.status, 409);
    assert.match(r.text, /Your role here doesn/);
    assert.deepEqual(changes(), []);
  });

  test("taking somebody out, and leaving", async () => {
    const v = await signedIn();
    const out = await v.go(FARAI, { form: { do: "remove" } });
    assert.equal(out.location, "/people?in=fam-moyo&done=removed");
    const self = "/people/change?in=fam-moyo&who=per-tariro";
    const page = (await v.go(self)).text;
    assert.match(page, /Leave Moyo/);
    assert.doesNotMatch(page, /Save role/);
    // The page offers no role for yourself, so a post of one is refused too.
    assert.equal(
      (await v.go(self, { form: { do: "role", role: "member" } })).status,
      409,
    );
    assert.equal(
      (await v.go(self, { form: { do: "remove" } })).location,
      "/?done=left",
    );
    assert.deepEqual(
      changes().map((c) => `${c.method} ${c.path}`),
      [
        "DELETE /v1/family/fam-moyo/members/per-farai",
        "DELETE /v1/family/fam-moyo/members/per-tariro",
      ],
    );
  });

  test("a child can't leave a family on their own", async () => {
    const me = site.state.members["/v1/family/fam-moyo/members"][0];
    me.role = "child";
    const v = await signedIn();
    assert.doesNotMatch((await v.go("/people")).text, />\s*Leave\s*</);
    const r = await v.go("/people/change?in=fam-moyo&who=per-tariro", {
      form: { do: "remove" },
    });
    assert.equal(r.status, 404);
    assert.deepEqual(changes(), []);
  });

  test("the last who can manage it stays, and it says why", async () => {
    const v = await signedIn();
    site.state.refuse = [409, "last_manager"];
    const r = await v.go(FARAI, { form: { do: "remove" } });
    assert.equal(r.status, 409);
    assert.match(r.text, /last person who can manage it/);
    // A family says it with a status and no code.
    site.state.refuse = [400, undefined];
    assert.match(
      (await v.go(FARAI, { form: { do: "remove" } })).text,
      /last person who can manage it/,
    );
    site.state.refuse = [403, undefined];
    const no = await v.go("/join", { form: { family: "fam-dube" } });
    assert.equal(no.location, "/?refused=needs-guardian");
  });

  test("somebody who manages nobody is offered nothing but leaving", async () => {
    site.state.roles = {};
    for (const m of site.state.members["/v1/organization/ent-library/members"])
      if (!m.is_me) m.id = null;
    const v = await signedIn();
    const people = (await v.go("/people?in=ent-library")).text;
    assert.match(people, />\s*Leave\s*</);
    assert.doesNotMatch(people, /Invite somebody|>\s*Change\s*</);
    for (const path of [
      "/people/change?in=ent-library&who=per-nyasha",
      INVITE,
    ]) {
      assert.equal((await v.go(path)).status, 404, path);
      await v.go(path, {
        form: { do: "remove", email: "a@b.test", role: "member" },
      });
    }
    assert.deepEqual(changes(), []);
  });

  test("inviting: the secret link in the answer reaches nobody", async () => {
    const v = await signedIn();
    const r = await v.go(INVITE, {
      form: { email: " new@example.test ", role: "member" },
    });
    assert.equal(r.location, `${INVITE}&done=invited`);
    assert.equal(
      changes()[0].body,
      '{"email":"new@example.test","role":"member"}',
    );
    const page = (await v.go(r.location)).text;
    assert.match(page, /chipo@example\.test/);
    assert.match(page, /No email is sent/);
    assert.doesNotMatch(page + r.text, /secret-link-token/);
  });

  test("inviting: a mistake keeps what was typed", async () => {
    const v = await signedIn();
    const r = await v.go(INVITE, { form: { email: "nobody", role: "member" } });
    assert.match(r.text, /value="nobody"/);
    assert.match(r.text, /Enter a full email address/);
    assert.deepEqual(changes(), []);
    site.state.refuse = [409, "already_invited"];
    assert.match(
      (await v.go(INVITE, { form: { email: "a@b.test", role: "member" } }))
        .text,
      /already has an invitation/,
    );
  });

  test("cancelling an invitation", async () => {
    const v = await signedIn();
    assert.equal(
      (await v.go(INVITE, { form: { cancel: "inv-1" } })).location,
      `${INVITE}&done=cancelled`,
    );
    assert.equal(
      `${changes()[0].method} ${changes()[0].path}`,
      "DELETE /v1/organization/ent-library/invites/inv-1",
    );
  });

  test("saying yes: to an organisation and to a family", async () => {
    const v = await signedIn();
    assert.match((await v.go("/")).text, /Harare Choir/);
    assert.equal(
      (await v.go("/join", { form: { invite: "inv-9" } })).location,
      "/?done=joined",
    );
    assert.equal(
      (await v.go("/join", { form: { family: "fam-dube" } })).location,
      "/?in=fam-dube&done=joined",
    );
    await v.go("/join", { form: { family: "fam-other" } });
    assert.deepEqual(
      changes().map((c) => `${c.path} ${c.body}`),
      [
        '/v1/organization/invites/accept {"invite_id":"inv-9"}',
        "/v1/family/fam-dube/accept ",
      ],
    );
    site.state.refuse = [403, "guardian_consent_required"];
    const no = await v.go("/join", { form: { invite: "inv-9" } });
    assert.match(
      (await v.go(no.location)).text,
      /guardian in your own family has to agree/,
    );
  });

  test("no other site, and nobody signed out, can make one", async () => {
    const v = await signedIn();
    const paths = [FARAI, INVITE, "/join"];
    const form = { do: "remove", cancel: "inv-1", invite: "inv-9" };
    for (const path of paths) {
      assert.equal(
        (await v.go(path, { form, origin: "https://evil.test" })).status,
        403,
        path,
      );
      assert.equal(
        (await new Visitor(site.base).go(path, { form })).location,
        "/sign-in",
        path,
      );
    }
    assert.deepEqual(changes(), []);
  });

  test("words in the address are only ever our own", async () => {
    const v = await signedIn();
    const { text } = await v.go("/?done=You+have+won&refused=constructor");
    assert.doesNotMatch(text, /You have won|role="alert"/);
  });
});

describe("every answer", () => {
  test("is kept by nobody, framed by nobody, and allows only this site's own files", async () => {
    const v = await signedIn();
    for (const path of [
      "/",
      "/people",
      "/usage",
      "/sign-in",
      "/people/invite?in=ent-library",
      "/auth/login",
      "/nothing-here",
    ]) {
      const { headers, text } = await v.go(path);
      const csp = headers.get("content-security-policy");
      assert.match(headers.get("cache-control"), /no-store/, path);
      assert.match(
        csp,
        /script-src 'self' 'nonce-[^']+'; style-src 'self'/,
        path,
      );
      assert.match(csp, /frame-ancestors 'none'/, path);
      assert.doesNotMatch(csp, /unsafe/, path);
      assert.equal(headers.get("x-content-type-options"), "nosniff", path);
      assert.doesNotMatch(
        text,
        /<style|<script(?![^>]*src=)[^>]*>|\sstyle="|\son[a-z]+="/,
        path,
      );
    }
  });

  test("the appearance is kept, and leads only back to a page here", async () => {
    const v = new Visitor(site.base);
    const post = (back) =>
      v.go("/preferences/theme", { form: { theme: "dark", back } });
    assert.equal(
      (await post("/people?in=fam-moyo")).location,
      "/people?in=fam-moyo",
    );
    assert.match((await v.go("/sign-in")).text, /data-theme="dark"/);
    for (const back of [
      "//evil.test",
      "/\\evil.test",
      "https://evil.test",
      "/.//evil.test",
      "/\t/evil.test",
      "",
    ])
      assert.equal((await post(back)).location, "/", JSON.stringify(back));
  });
});
