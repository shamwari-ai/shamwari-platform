# Shamwari Platform

> Where people see and manage their families and organisations in Shamwari. Astro on Cloudflare Workers.

[![CI](https://github.com/shamwari-ai/shamwari-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/shamwari-ai/shamwari-platform/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](https://www.apache.org/licenses/LICENSE-2.0)
![Astro](https://img.shields.io/badge/Astro-BC52EE?style=flat-square&logo=astro&logoColor=white)

**Status:** built, not released | **Address:** `admin.shamwari.ai` (nothing answers there yet)

---

## What it is

The place a person goes to look after the families and organisations they
belong to in Shamwari. It uses the shared frame every Bundu admin uses
(`@bundu/ui`), with Shamwari's colour and mark.

| Page     | What it shows                                                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Overview | Your families and organisations, your role in each, how many people are in it, and invitations to say yes to                                                                                           |
| People   | Who is in it, their role, and who was invited and has not joined yet. As your role allows: change a role, take somebody out, invite, or leave. A child can't leave a family: a guardian takes them out |
| Usage    | Your own plan, what is left of it, and which models answered                                                                                                                                           |

What it never shows is a chat. Only the person who wrote a chat can read it, and
this site has no way to ask for one.

It is not:

- **the account site.** Password, sign-in methods, devices and sessions stay on
  [identity.mukoko.com](https://identity.mukoko.com).
- **the Nyuchi console.** What Nyuchi staff look after behind the app belongs in
  `nyuchi-platform`, not here.
- **the API key console** this repository was first planned to be. One public
  API product for every app is being planned separately. `platform.shamwari.ai`
  still answers from an old Vercel project that is not this one.

## How it runs

One Worker, `shamwari-admin`, apart from the app: either can fail or be released
without the other. It holds no database and no key to one.

| Binding           | Used for                                                                        |
| ----------------- | ------------------------------------------------------------------------------- |
| `SERVERS_API`     | Families, organisations and who is in them (`nyuchi-servers-api-edge`)          |
| `GATEWAY`         | The person's own plan and usage (`shamwari-gateway`)                            |
| `PAGE_LIMIT`      | 120 pages a minute for one person, so nobody uses up the calls everybody shares |
| `SESSION_REFRESH` | A Durable Object, so that two tabs never renew one sign-in twice                |

Every call carries the person's own sign-in and nothing else, so it can only
answer for them. The binding tells the Servers API that this Worker is asking
(`props.caller`), and the Servers API opens only the routes in `src/lib/api.ts` to it.

What a role allows is decided by the Servers API, on every call. It names the
roles a person may give and the rows they may change, and the pages offer only
those. An invitation answers with a secret link: this site never passes it on,
and nobody needs it. The invited person sees the invitation here once they sign
in with that address.

Sign-in is WorkOS, with the same application as the account site. The browser
holds one sealed cookie and never a token. The app seals its cookie with the same
secret, so this site makes a key of its own from it: a cookie from one opens
nothing on the other. `src/auth/session.ts` has the rules.

A profile picture is shown only from `profile-images.mukoko.com`. From anywhere
else, whoever set it would learn who looked, so the page shows initials.

Pages are rendered on the server. A part that fails says so in its own place and
leaves the rest of the page standing.

## Working on it

```bash
npm ci
npm run build         # the Worker, in .cloudflare/output
npm run check         # types, unit tests, then the built Worker with fakes behind it
npm run preview:stub  # the built site on this machine, with made-up people
npm run format
```

The end-to-end tests run the Worker that `npm run build` made, so build first.
Where Playwright is installed they also open every page in a browser, on a phone
and a desktop, light and dark, and check the accessibility rules. Elsewhere those
tests skip. `SHOTS=<folder>` keeps the pictures.

## How it goes online

`cloudflare.config.ts` gives the Worker one address, `admin.shamwari.ai`, with no
`workers.dev` address and no previews. **Deploying it opens it to anybody with a
Mukoko account**, so the first deploy comes last:

1. A security review has passed, and the owner has said yes. Both done, 2026-12-29.
2. The Servers API changes that open the reads and the changes to this Worker are
   live (nyuchi/nyuchi-servers-api#480 and #489).
3. `https://admin.shamwari.ai/callback` is added to the WorkOS application.
4. The Worker is deployed.

Nothing in the app links here until the owner has tried it with a real account.

## Not here yet

- Adding somebody to a family. People links to the account site for that.
- Saying no to a family. The account site has that.
- An email to somebody who is invited.
- What a whole family or organisation has used. Shamwari counts per person.
- Languages other than English.
