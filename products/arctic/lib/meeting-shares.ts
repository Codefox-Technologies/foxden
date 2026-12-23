import { getUsersByEmails } from "./db";
import { sendMeetingShareEmail } from "./email";
import { orgBrand } from "./org-brand";
import { slugForMeeting } from "./utils";
import { companyBrand } from "./workspace-profile";
import type { Meeting } from "./types";

export const SHARED_WITH_MAX = 100;

/** Lowercased, valid, deduped, bounded. */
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
    if (out.length >= SHARED_WITH_MAX) break; // A cap for a runaway paste.
  }
  return out;
}

/**
 * Carries no content, on purpose: a grant must not become a broadcast of the notes. True when the mail service
 * took it.
 */
export async function notifyNewShares(
  meeting: Meeting,
  recipients: string[],
  ctx: { orgId: string; userId: string; email: string },
): Promise<boolean> {
  let fromName = ctx.email.split("@")[0] || ctx.email;
  try {
    const rows = await getUsersByEmails([ctx.email], ctx.orgId);
    const hit = rows.find((r) => r.email.toLowerCase() === ctx.email.toLowerCase());
    if (hit?.name) fromName = hit.name;
  } catch {
    /* Database unavailable: the local part will do. */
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
    shareUrl: `${base}/m/${slugForMeeting(meeting)}`,
    brand: await orgBrand(ctx.orgId),
    company: companyBrand(ctx.orgId),
  });
  if ("error" in result) {
    // Never log recipients.
    console.error(`[share-notify] provider error for meeting=${meeting.id}: ${result.error}`);
    return false;
  }
  return true;
}

