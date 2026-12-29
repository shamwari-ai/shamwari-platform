import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { acceptInvite, joinFamily } from "../lib/api.ts";
import { after, chosen } from "../lib/places.ts";

/** Says yes to an invitation. It goes back to Overview, which says how it went. */
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const form = await request.formData();
  const value = (name: string) => {
    const v = form.get(name);
    return typeof v === "string" ? v : "";
  };
  const { token, workspaces } = locals;
  const family = value("family")
    ? chosen(workspaces.ok ? workspaces.data : [], value("family"))
    : null;
  const invite = value("invite");
  if (!family && !invite) return redirect("/", 303);
  const out = family
    ? await joinFamily(env, token, family.id)
    : await acceptInvite(env, token, invite);
  return redirect(
    out.ok ? after("/", family, "joined") : `/?refused=${out.why}`,
    303,
  );
};
