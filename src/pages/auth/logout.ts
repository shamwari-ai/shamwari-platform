import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { signOut } from "../../auth/session.ts";
import { makePort } from "../../auth/workos-port.ts";

export const POST: APIRoute = async ({ request, locals }) =>
  signOut(request, await makePort(env), (work) =>
    locals.cfContext.waitUntil(work),
  );
