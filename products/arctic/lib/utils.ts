import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { clockTime, dayLabel, shortDate } from "@codefox/shared/format";
import { slugify } from "@codefox/shared/format/slug.ts";
import { PLAYGROUND_WORKSPACE_LABEL } from "./playground-copy";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatClock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** Unlike `formatClock` this rolls over into hours: "90:00" would read as a time of day. */
export function formatTimecode(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** "Today · 14:05", "Yesterday · 09:30", then a short date. */
export function relativeDate(iso: string): string {
  const day = dayLabel(iso);
  return ["Today", "Yesterday", "Tomorrow"].includes(day) ? `${day} · ${clockTime(iso)}` : shortDate(iso);
}

/** ASCII letters and digits only, at most 60 characters, "meeting" when nothing is left. */
export function slugifyTitle(s: string): string {
  return slugify(s, { maxLength: 60, fallback: "meeting" });
}

/**
 * `<kebab-title>-<12 characters>`: the end is `meeting.id` after `m_`, so the id can be read back without a
 * lookup.
 */
export function slugForMeeting(m: { id: string; title: string }): string {
  const suffix = m.id.replace(/^m_/, "");
  return `${slugifyTitle(m.title)}-${suffix}`;
}

/** Null when it does not look right: a 404. The id is the 12 characters after the last hyphen. */
export function idFromSlug(slug: string): string | null {
  const idx = slug.lastIndexOf("-");
  if (idx < 0 || idx === slug.length - 1) return null;
  const suffix = slug.slice(idx + 1);
  if (!/^[a-z0-9]{12}$/i.test(suffix)) return null;
  return `m_${suffix}`;
}

/**
 * The stored name wins: with `EXPLICIT_ORG_DOMAINS` the viewer's own domain can be another company's. Empty
 * when nothing is known, and callers then say "your organization".
 */
export function orgLabelFrom(
  email?: string | null,
  orgId?: string | null,
  orgName?: string | null,
  playground = false,
): string {
  // Whatever its stored name ("Guest's workspace").
  if (playground) return PLAYGROUND_WORKSPACE_LABEL;
  if (orgName?.trim()) return orgName.trim();
  const domain = email?.split("@")[1] ?? "";
  const base = domain
    ? domain.split(".")[0]
    : (orgId ?? "").replace(/^org_/, "").split("_")[0];
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : "";
}
