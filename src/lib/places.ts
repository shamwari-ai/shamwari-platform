import type { NavGroup } from "@bundu/ui/app/nav";

import type { Workspace } from "./api.ts";

/** The family or organisation a page is about: `?in=<id>`. */
export const IN = "in";

/**
 * The one asked for, or the first when none is. Null when the address names one
 * the person does not belong to: the page then says so, and nothing is asked.
 */
export function chosen(
  mine: readonly Workspace[],
  asked: string | null,
): Workspace | null {
  if (!asked) return mine[0] ?? null;
  return mine.find((w) => w.id === asked) ?? null;
}

export const at = (path: string, w: Workspace | null): string =>
  w ? `${path}?${IN}=${encodeURIComponent(w.id)}` : path;

/** The side menu, the phone menu and quick search all come from this. */
export function places(w: Workspace | null): NavGroup[] {
  return [
    {
      items: [
        {
          href: at("/", w),
          label: "Overview",
          description: "Your families and organisations, and your role in each",
          icon: "home",
        },
        {
          href: at("/people", w),
          label: "People",
          description: "Who is in it",
          icon: "users",
        },
        {
          href: at("/usage", w),
          label: "Usage",
          description: "Your plan, and what you have left",
          icon: "gauge",
        },
      ],
    },
  ];
}

export const currentPlace = (path: string, w: Workspace | null): string =>
  at(["/people", "/usage"].find((p) => path === p) ?? "/", w);
