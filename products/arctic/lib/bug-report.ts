import { idFromSlug, slugForMeeting } from "./utils";
import { bugIntakeDestination, withSuiteOrigins } from "@codefox/shared/env";

/**
 * Null when not wired. Both halves are needed: an apex that resolves the origin must never be enough to start
 * posting reports. Arctic has no env schema, so `withSuiteOrigins` is applied here.
 */
export function bugReportDestination(): { origin: string; secret: string } | null {
  return bugIntakeDestination(withSuiteOrigins(process.env));
}

export function bugReportConfigured(): boolean {
  return bugReportDestination() !== null;
}

/**
 * The slug in `/m/<title-slug>-<id>` is the meeting's title, which for a private meeting is sealed at rest and
 * must never travel to the work tracker. Cut to `/m/meeting-<id>`, or `/m/meeting` when the id cannot be read.
 */
export function stripMeetingSlugs(text: string): string {
  return text.replace(/\/m\/([^/?#\s]+)/g, (_all, slug: string) => {
    const id = idFromSlug(slug);
    return id ? `/m/${slugForMeeting({ id, title: "" })}` : "/m/meeting";
  });
}

/** {@link stripMeetingSlugs} on every place the dialog captures an address. */
export function withoutMeetingTitles(body: unknown): unknown {
  if (!body || typeof body !== "object") return body;
  const b = body as { context?: Record<string, unknown> };
  if (!b.context || typeof b.context !== "object") return body;
  const c = { ...b.context };
  for (const k of ["pageUrl", "route"]) if (typeof c[k] === "string") c[k] = stripMeetingSlugs(c[k] as string);
  if (Array.isArray(c.requests)) {
    c.requests = c.requests.map((r) =>
      r && typeof r === "object" && typeof (r as { path?: unknown }).path === "string"
        ? { ...(r as object), path: stripMeetingSlugs((r as { path: string }).path) }
        : r,
    );
  }
  return { ...b, context: c };
}
