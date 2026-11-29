import { getUsersByEmails } from "./db";
import { sendMeetingShareEmail } from "./email";
import { orgBrand } from "./org-brand";
import { slugForMeeting } from "./utils";
import type { Meeting } from "./types";

/**
 * Per-person shares — the plain-email list in `meeting.sharedWith` — shared by
 * `PATCH /api/meetings/[id]` and the MCP tool `update_meeting`, so both clean
 * the list and tell the newly added people the same way.
 */

/** Most addresses one meeting's share list holds. */
export const SHARED_WITH_MAX = 100;

/**
 * Sanitize a client-supplied per-person share list: lowercased, valid, deduped,
 * bounded. A share is simply an address the owner hands a read to — there is no
 * org-member trust signal to recompute (unlike invitedAttendees), so this is
 * the plain-email cousin of normalizeAttendeesFromPatch.
 */
export function normalizeSharedWith(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const email = item.trim().toLowerCase();
    if (!email.includes("@") || email.length > 254 || seen.has(email)) continue;
    seen.add(email);
    out.push(email);
    if (out.length >= SHARED_WITH_MAX) break; // a runaway-paste cap
  }
  return out;
}

/**
 * The "you now have access" email for newly shared-in addresses. Every content
 * section is off on purpose: access changed, but the notes themselves stay
 * behind the authz'd meeting view — the recipient gets the title, who shared
 * it, and the open button. Sending a full copy here would quietly turn an
 * access grant into a content broadcast, which is the exact confusion the
 * email route's rename (see `[id]/email/route.ts`) exists to end.
 */
export async function notifyNewShares(
  meeting: Meeting,
  recipients: string[],
  ctx: { orgId: string; userId: string; email: string },
): Promise<void> {
  let fromName = ctx.email.split("@")[0] || ctx.email;
  try {
    const rows = await getUsersByEmails([ctx.email], ctx.orgId);
    const hit = rows.find((r) => r.email.toLowerCase() === ctx.email.toLowerCase());
    if (hit?.name) fromName = hit.name;
  } catch {
    /* db unavailable — local-part fallback is fine */
  }
  const base = (
    process.env.APP_URL?.trim() ||
    process.env.PUBLIC_BASE_URL?.trim() ||
    ""
  ).replace(/\/$/, "");
  const result = await sendMeetingShareEmail({
    meeting,
    recipients,
    fromName,
    fromEmail: ctx.email,
    include: { summary: false, notes: false, transcript: false, recording: false },
    shareUrl: `${base}/m/${slugForMeeting(meeting)}`,
    brand: await orgBrand(ctx.orgId),
  });
  if ("error" in result) {
    // Provider error, without recipients — same logging rule as the email route.
    console.error(`[share-notify] provider error for meeting=${meeting.id}: ${result.error}`);
  }
}

