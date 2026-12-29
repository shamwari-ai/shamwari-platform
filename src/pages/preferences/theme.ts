import type { APIRoute } from "astro";

import { THEME_COOKIE, parseTheme, safeBack } from "../../lib/preferences.ts";

/** A plain form post, so it works with no script and the first paint is right. */
export const POST: APIRoute = async ({ request, cookies, redirect, url }) => {
  const form = await request.formData();
  const theme = parseTheme(String(form.get("theme") ?? ""));
  if (theme === "system") cookies.delete(THEME_COOKIE, { path: "/" });
  else
    cookies.set(THEME_COOKIE, theme, {
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      maxAge: 400 * 24 * 60 * 60,
    });
  return redirect(safeBack(form.get("back"), url.origin), 303);
};
