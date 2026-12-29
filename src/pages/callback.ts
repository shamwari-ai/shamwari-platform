import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { finishSignIn } from "../auth/session.ts";
import { makePort } from "../auth/workos-port.ts";

export const GET: APIRoute = async ({ request }) =>
  finishSignIn(request, await makePort(env));
