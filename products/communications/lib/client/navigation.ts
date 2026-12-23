import type { Role } from "@codefox/shared/access";
import { SETTINGS_HOME } from "@/components/settings/sections";

export type DestinationKey = "inbox" | "overview" | "knowledge" | "channels" | "settings";

export type Destination = { key: DestinationKey; href: string; label: string; active: boolean };

export const SIGN_OUT_ACTION = "/api/auth/logout";

function within(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function destinations(role: Role, pathname: string): Destination[] {
  const all: Omit<Destination, "active">[] = [
    { key: "inbox", href: "/inbox", label: "Inbox" },
    { key: "overview", href: "/overview", label: "Overview" },
    { key: "knowledge", href: "/knowledge", label: "Knowledge" },
    { key: "channels", href: "/channels", label: "Channels" },
    ...(role === "admin" ? [{ key: "settings" as const, href: SETTINGS_HOME, label: "Settings" }] : []),
  ];
  return all.map((d) => ({
    ...d,
    active: within(pathname, d.key === "settings" ? "/settings" : d.href),
  }));
}

/** The product's own name for the current screen, for a bug report's `route`. */
export function screenName(role: Role, pathname: string): string | null {
  return destinations(role, pathname).find((d) => d.active)?.label ?? null;
}
