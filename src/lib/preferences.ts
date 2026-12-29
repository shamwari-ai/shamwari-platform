/** Two choices kept in the browser: appearance, and whether the side menu is folded. */
export const THEME_COOKIE = "shamwari_admin_theme";
export const SIDEBAR_COOKIE = "shamwari_admin_sidebar";

export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export const parseTheme = (value: string | null | undefined): Theme =>
  THEMES.find((t) => t === value) ?? "system";

/**
 * Where to go back to: a page of this site, or the first one. The address is
 * read as a browser reads it, so `//elsewhere` in any spelling is not a page.
 */
export function safeBack(value: unknown, origin: string): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/";
  if (!URL.canParse(value, origin)) return "/";
  const url = new URL(value, origin);
  return url.origin === origin && !url.pathname.startsWith("//")
    ? url.pathname + url.search
    : "/";
}
