import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";

import { Visitor, start } from "./stack.mjs";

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

describe("what is asked for", () => {
  test("only reads, only with the person's own sign-in, and no other header of theirs", async () => {
    const v = await signedIn();
    for (const path of ["/", "/people", "/usage", "/?in=ent-library"])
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
        assert.deepEqual(
          site.calls.filter((c) => c.to !== "workos").map((c) => c.path),
          ["/v1/workspaces"],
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
      "Tariro Moyo (you)",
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
    assert.match(
      (await v.go("/people?in=fam-dube")).text,
      /once you accept the invitation/,
    );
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

describe("every answer", () => {
  test("is kept by nobody, framed by nobody, and allows only this site's own files", async () => {
    const v = await signedIn();
    for (const path of [
      "/",
      "/people",
      "/usage",
      "/sign-in",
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
