import type { Member, Refusal, Usage, UsageWindow, Workspace } from "./api.ts";

/** Where members, invitations and roles are changed, and the account itself. */
export const ACCOUNT_SITE = "https://identity.mukoko.com";
export const APP = "https://shamwari.ai/chat/";

export const KIND: Record<Workspace["kind"], string> = {
  family: "Family",
  organization: "Organisation",
};
/** In the middle of a sentence. */
export const THE_KIND: Record<Workspace["kind"], string> = {
  family: "family",
  organization: "organisation",
};

/** "org-admin" reads "Org admin". */
export function roleName(role: string | null): string {
  const words = (role ?? "").replace(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Member";
}

export function memberName(m: Member): string {
  if (m.name) return m.name;
  if (m.username) return `@${m.username}`;
  return m.pending ? "Someone invited" : "Private profile";
}

export const planName = (plan: string): string =>
  `Mukoko ${plan.charAt(0).toUpperCase()}${plan.slice(1)}`;

export const WINDOW: Record<UsageWindow, string> = {
  seven_hours: "These 7 hours",
  week: "This week",
  month: "This month",
};

/** What a full answer with sources takes. Measured by the app, and only used to say "about". */
const TOKENS_PER_ANSWER = 4_000;

type Limit = Pick<Usage["windows"][number], "used" | "limit">;
/** Rounded down, so it never reads as used up while something is left. */
export const percentUsed = ({ used, limit }: Limit): number =>
  Math.min(100, Math.floor((used / limit) * 100));

export function whatIsLeft(w: Limit): string {
  if (w.used >= w.limit) return "Nothing left for now";
  const answers = Math.floor((w.limit - w.used) / TOKENS_PER_ANSWER);
  if (answers < 1) return "Less than one full answer left";
  const n = answers.toLocaleString("en-GB");
  return `About ${n} full ${answers === 1 ? "answer" : "answers"} left`;
}

/** "@cf/zai-org/glm-5.3" is an address; "glm-5.3" is the name. */
export const modelName = (id: string): string =>
  id.slice(id.lastIndexOf("/") + 1) || id;

/** In the person's own time zone when Cloudflare knows it, and always named. */
export function when(iso: string, timeZone?: string): string {
  const show = (zone: string) =>
    new Intl.DateTimeFormat("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: zone,
      timeZoneName: "short",
    }).format(new Date(iso));
  try {
    return show(timeZone ?? "Africa/Harare");
  } catch {
    return show("Africa/Harare");
  }
}

/** Why a change was not made, and what to do. Each says that nothing changed. */
export const NOT_CHANGED: Record<Refusal, string> = {
  "signed-out": "Your sign-in has ended. Sign in again, then try once more.",
  refused: "Nothing was changed. Your role here doesn't allow it.",
  unavailable:
    "We couldn't confirm that this was saved. Check the list before you try again.",
  "last-manager":
    "Nothing was changed. This is the last person who can manage it, so give somebody else that role first.",
  "already-invited":
    "That address already has an invitation. Cancel it first if you want to change the role.",
  "already-member": "That person is already in it.",
  "not-an-email": "Enter a full email address, such as name@example.com.",
  "too-many":
    "There have been too many invitations for now. Cancel some, or try again later.",
  "ask-again": "This invitation no longer works. Ask for a new one.",
  "needs-guardian": "A guardian in your own family has to agree first.",
  "own-invite": "You can't accept an invitation that you sent.",
  "confirm-email":
    "Confirm your email address in your Mukoko account first, then try again.",
  gone: "Nothing was changed. That person or invitation isn't there any more.",
  changed:
    "Nothing was changed. Somebody else changed this first, or it would leave nobody to manage it.",
};

/** What was just done, named in the address by its key only. */
const DONE = {
  role: "The role is changed.",
  removed: "They are no longer in it.",
  left: "You have left.",
  joined: "You have joined.",
  invited:
    "The invitation is ready. No email is sent, so tell them: they will see it here when they sign in with that address.",
  cancelled: "The invitation is cancelled.",
} as const;
export type Done = keyof typeof DONE;
export const isRefusal = (key: string | null): key is Refusal =>
  key !== null && Object.hasOwn(NOT_CHANGED, key);
export const doneText = (key: string | null): string | null =>
  key && Object.hasOwn(DONE, key) ? DONE[key as Done] : null;
