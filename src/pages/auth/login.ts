import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { startSignIn } from "../../auth/session.ts";
import { makePort } from "../../auth/workos-port.ts";

const randomState = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

export const GET: APIRoute = async () =>
  startSignIn(await makePort(env), randomState());
