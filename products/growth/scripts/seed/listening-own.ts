import { and, eq, isNull, ne } from "drizzle-orm";
import { listeningAccounts, socialAccounts } from "@/lib/db/schema";
import { syncOwnAccounts } from "@/lib/listening/own";
import type { FakeScript } from "@/lib/social/routes/fake";
import type { SeedCtx } from "./ctx";

/**
 * A comment on the practice Bluesky account is still to come, so a worker running in the preview hears
 * it within minutes. Made once: rows there already are left as they are.
 */
export async function seedOwnChannels({ db, now }: SeedCtx): Promise<void> {
  const company = await db.select().from(socialAccounts).where(and(isNull(socialAccounts.ownerId), ne(socialAccounts.state, "disconnected")));
  const had = new Set((await db.select({ id: listeningAccounts.accountId }).from(listeningAccounts)).map((r) => r.id));
  for (const a of company) {
    if (had.has(a.id) || a.route !== "fake") continue;
    const script = ((a.config as { fake?: FakeScript }).fake ?? {}) as FakeScript;
    if (a.network === "mastodon") await db.update(socialAccounts).set({ config: { ...a.config, scopes: ["write:statuses", "write:media", "read:statuses", "profile"] } }).where(eq(socialAccounts.id, a.id));
    if (a.network === "bluesky" && !script.comments?.length) {
      const at = new Date(now.getTime() + 10 * 60_000).toISOString();
      const comments: NonNullable<FakeScript["comments"]> = [{ at, author: "Nell Fairweather", words: "Just saw the aisle post. Do you do site surveys for small workshops?" }];
      await db.update(socialAccounts).set({ config: { ...a.config, fake: { ...script, comments } } }).where(eq(socialAccounts.id, a.id));
    }
  }
  await syncOwnAccounts(db, now);
  for (const a of company) {
    if (had.has(a.id) || a.state !== "connected" || a.network === "mastodon") continue;
    // As a worker left them. The cursor starts now, so the comment still to come is heard.
    await db.update(listeningAccounts).set({ lastReadAt: new Date(now.getTime() - 60_000), cursor: { at: now.toISOString() } }).where(eq(listeningAccounts.accountId, a.id));
  }
}
