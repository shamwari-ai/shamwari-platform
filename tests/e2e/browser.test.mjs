/**
 * The pages in a real browser: phone and desktop, light and dark. SHOTS=<folder>
 * also keeps a picture of each.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";

import { Visitor, start } from "./stack.mjs";

const require = createRequire(import.meta.url);
const AXE = require.resolve("axe-core/axe.min.js");
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  // Not a dependency: the browser is part of the machine, where there is one.
}
const options = { skip: !chromium && "no Playwright on this machine" };

let site, browser, jar;
before(async () => {
  if (!chromium) return;
  site = await start();
  browser = await chromium.launch();
  const v = new Visitor(site.base);
  await v.signIn();
  jar = v.jar;
});
after(async () => {
  await browser?.close();
  await site?.stop();
});

const SIZES = {
  phone: {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  },
  desktop: { viewport: { width: 1280, height: 800 } },
};

async function open(size, colorScheme, signedIn = true) {
  // The Content-Security-Policy stays on, so what it blocks is caught below.
  const context = await browser.newContext({
    ...SIZES[size],
    colorScheme,
    deviceScaleFactor: process.env.SHOTS ? 2 : 1,
  });
  if (signedIn)
    await context.addCookies(
      [...jar].map(([name, value]) => ({
        name,
        value,
        domain: "localhost",
        path: "/",
        secure: true,
        httpOnly: true,
      })),
    );
  const page = await context.newPage();
  const faults = [];
  page.on("console", (m) => m.type() === "error" && faults.push(m.text()));
  page.on("pageerror", (e) => faults.push(String(e)));
  return { context, page, faults };
}

for (const size of Object.keys(SIZES))
  for (const scheme of ["light", "dark"])
    test(
      `${size}, ${scheme}: every page fits, reads and passes the accessibility rules`,
      options,
      async () => {
        for (const [name, path] of [
          ["overview", "/"],
          ["people", "/people"],
          ["change", "/people/change?in=fam-moyo&who=per-farai"],
          ["invite", "/people/invite?in=ent-library"],
          ["usage", "/usage"],
          ["sign-in", "/sign-in"],
        ]) {
          const { context, page, faults } = await open(
            size,
            scheme,
            name !== "sign-in",
          );
          await page.goto(site.base + path, { waitUntil: "networkidle" });
          if (process.env.SHOTS)
            await page.screenshot({
              path: `${process.env.SHOTS}/${name}-${size}-${scheme}.png`,
            });
          const wide = await page.evaluate(
            () => document.documentElement.scrollWidth - innerWidth,
          );
          assert.ok(wide <= 0, `${name} is ${wide}px too wide`);
          await page.evaluate(
            await (await import("node:fs/promises")).readFile(AXE, "utf8"),
          );
          const { violations } = await page.evaluate(() =>
            globalThis.axe.run(),
          );
          assert.deepEqual(
            violations.map(
              (v) =>
                `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
            ),
            [],
            name,
          );
          assert.deepEqual(faults, [], name);
          await context.close();
        }
      },
    );

test(
  "keyboard: the skip link, quick search and the phone menu",
  options,
  async () => {
    const { context, page } = await open("desktop", "light");
    await page.goto(site.base);
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(() => document.activeElement.textContent.trim()),
      "Skip to content",
    );
    await page.keyboard.press("Enter");
    assert.equal(new URL(page.url()).hash, "#main");
    await page.keyboard.press("Control+k");
    await page.keyboard.type("usage");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/usage/);
    await context.close();

    const phone = await open("phone", "light");
    await phone.page.goto(site.base);
    const menu = phone.page.locator("#admin-sidebar");
    await phone.page.getByRole("button", { name: "Open navigation" }).click();
    assert.ok(await menu.isVisible());
    if (process.env.SHOTS)
      await phone.page.screenshot({
        path: `${process.env.SHOTS}/menu-phone-light.png`,
      });
    await phone.page.keyboard.press("Escape");
    await phone.page.waitForTimeout(400);
    assert.ok(!(await menu.evaluate((e) => e.matches(":popover-open"))));

    // The shared mobile drawer also exposes its own bottom-left close
    // control. Real touch users must not need a physical Escape key.
    await phone.page.getByRole("button", { name: "Open navigation" }).click();
    const close = phone.page.getByRole("button", { name: "Close navigation" });
    assert.ok(await close.isVisible());
    const drawerBounds = await menu.boundingBox();
    const closeBounds = await close.boundingBox();
    assert.ok(drawerBounds && closeBounds);
    assert.ok(closeBounds.x < drawerBounds.x + drawerBounds.width / 2);
    assert.ok(closeBounds.y > drawerBounds.y + drawerBounds.height * 0.8);
    await close.click();
    await phone.page.keyboard.press("Tab");
    assert.ok(!(await menu.evaluate((e) => e.matches(":popover-open"))));
    await phone.context.close();
  },
);

test(
  "appearance and signing out, by pressing what is on the page",
  options,
  async () => {
    const { context, page } = await open("desktop", "light");
    await page.goto(site.base);
    const out = page.getByRole("button", { name: "Sign out" });
    if (!(await out.isVisible()))
      await page
        .locator("header details summary, header [popovertarget]")
        .last()
        .click();
    await out.click();
    await page.waitForURL(/\/sign-in/);
    await context.close();
  },
);
