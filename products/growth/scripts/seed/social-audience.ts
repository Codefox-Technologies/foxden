import { and, inArray, isNull, ne } from "drizzle-orm";
import { socialAccountDays, socialAccounts } from "@/lib/db/schema";
import { dayOf } from "@/lib/social/audience";
import { practiceAudience } from "@/lib/social/routes/fake";
import type { SeedCtx } from "./ctx";

/** A weekend the job missed (no rows) and one read that failed (a row that says so). */
const MISSED = [40, 41, 12];
const FAILED = 23;

/**
 * The same counts the practice network answers the job with. LinkedIn gives no member's count, so
 * Tamsin's own profile has none. Made once: a day already kept is left as it is.
 */
export async function seedAudience(ctx: Pick<SeedCtx, "db" | "now">, broken: { facebook: string; brokenDaysAgo: number }): Promise<void> {
  const { db, now } = ctx;
  const accounts = await db
    .select({ id: socialAccounts.id, remoteId: socialAccounts.remoteId, network: socialAccounts.network })
    .from(socialAccounts)
    .where(and(isNull(socialAccounts.ownerId), ne(socialAccounts.state, "disconnected"), inArray(socialAccounts.network, ["bluesky", "mastodon", "linkedin", "facebook"]), inArray(socialAccounts.route, ["fake"])));
  const rows: Array<typeof socialAccountDays.$inferInsert> = [];
  for (const a of accounts) {
    for (let ago = 90; ago >= 0; ago--) {
      if (MISSED.includes(ago)) continue;
      if (a.id === broken.facebook && ago < broken.brokenDaysAgo) continue;
      const at = new Date(now.getTime() - ago * 86_400_000);
      at.setUTCHours(3, 10, 0, 0);
      if (ago === FAILED && a.network === "bluesky") {
        rows.push({ accountId: a.id, day: dayOf(at), followers: null, note: "Bluesky did not answer.", readAt: at });
        continue;
      }
      const c = practiceAudience(a.remoteId, at, a.network);
      rows.push({ accountId: a.id, day: dayOf(at), followers: c.followers, following: c.following ?? null, posts: c.posts ?? null, readAt: at });
    }
  }
  for (let i = 0; i < rows.length; i += 500) await db.insert(socialAccountDays).values(rows.slice(i, i + 500)).onConflictDoNothing();
}
