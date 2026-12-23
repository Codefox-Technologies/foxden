import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { mentions, posts, postTargets, socialAccounts, watchItems } from "@/lib/db/schema";
import { saveIdea, markIdeaUsed } from "@/lib/listening/ideas";
import { forgetAuthor } from "@/lib/listening/forget";
import { storeHeard, type Incoming } from "@/lib/listening/intake";
import { draftReply, runReplySend, sendReply } from "@/lib/listening/replies";
import { createWatchItem } from "@/lib/listening/watch";
import type { SeedCtx } from "./ctx";

/** Through listening's own writers. Made once: a second run finds the first comment and changes nothing. */
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const FIRST = "practice:instagram:larkmoorsupply:c-hollis-1";

export async function seedListeningMore({ db, tamsin, now }: SeedCtx): Promise<void> {
  const ok = <T,>(v: T | { error: string }, what: string): T => {
    if (v && typeof v === "object" && "error" in v) throw new Error(`Listening, ${what}: ${(v as { error: string }).error}`);
    return v as T;
  };
  const [made] = await db.select({ id: mentions.id }).from(mentions).where(and(eq(mentions.source, "own"), eq(mentions.remoteId, FIRST))).limit(1);
  if (made) return;
  const accounts = await db.select({ id: socialAccounts.id, remoteId: socialAccounts.remoteId }).from(socialAccounts).where(and(isNull(socialAccounts.ownerId), inArray(socialAccounts.remoteId, ["larkmoor:instagram", "larkmoor:linkedin-page", "larkmoor:bluesky"])));
  const acct = (key: string) => accounts.find((a) => a.remoteId === `larkmoor:${key}`)?.id ?? null;
  // The accounts through Upload-Post are not read for comments.
  const ig = acct("instagram");
  const linkedin = acct("linkedin-page");
  const bluesky = acct("bluesky");
  if (!ig || !linkedin || !bluesky) return;
  const at = (ago: number) => new Date(now.getTime() - ago);
  // And its record on that account: a reply names it as its parent.
  const under = async (postName: string, accountId: string) => {
    const [row] = await db.select({ postId: posts.id, remoteId: postTargets.remoteId, url: postTargets.remoteUrl }).from(postTargets).innerJoin(posts, eq(posts.id, postTargets.postId)).where(and(eq(posts.name, postName), isNull(posts.ownerId), eq(postTargets.accountId, accountId))).limit(1);
    return row?.remoteId ? { postId: row.postId, parent: { remote_id: row.remoteId, url: row.url ?? "" }, threadRoot: row.remoteId } : { postId: null };
  };
  const store = async (c: Incoming, ago: number) => (await storeHeard(db, "own", [c], at(ago))).stored[0]?.id ?? null;

  await store({ kind: "comment", accountId: ig, network: "instagram", ...(await under("Five bays, five sites", ig)), remoteId: FIRST, url: "https://practice.invalid/instagram/larkmoorsupply/c-hollis-1", words: "Is the cold store one rated for a blast freezer too? We run at minus thirty.", author: { name: "Hollis Fenwick", handle: "hollis_coldchain", key: "instagram:hollis_coldchain" } }, 8 * DAY);
  const aisles = await store({ kind: "comment", accountId: ig, network: "instagram", ...(await under("Ten seconds down aisle 4", ig)), remoteId: "practice:instagram:larkmoorsupply:c-fern-1", url: "https://practice.invalid/instagram/larkmoorsupply/c-fern-1", words: "How wide are those aisles? Our reach truck needs 2.7 metres and every supplier tells us something different.", author: { name: "Fern Okoye", handle: "forkliftfern", key: "instagram:forkliftfern" } }, 5 * DAY);
  const walkthrough = await store({ kind: "comment", accountId: linkedin, network: "linkedin", ...(await under("How we inspect a racking run", linkedin)), remoteId: "practice:linkedin:larkmoor:c-dana-1", url: "https://practice.invalid/linkedin/larkmoor/c-dana-1", words: "Great walkthrough. Do you inspect racking you did not install? Ours is twelve years old and nobody has looked at it.", author: { name: "Dana Whitlock", handle: "Dana Whitlock", key: "linkedin:dana-whitlock" } }, 16 * DAY);
  const dayton = await store({ kind: "addressed", accountId: bluesky, network: "bluesky", remoteId: "practice:bluesky:daytonpallets:1", url: "https://practice.invalid/bluesky/daytonpallets/1", words: "@larkmoor-supply.example any chance of a site survey in Dayton next week? Two aisles of drive-in racking to look at.", author: { name: "Dayton Pallet Co.", handle: "daytonpallets.example", key: "bluesky:daytonpallets.example" } }, 26 * HOUR);
  const forgotten = await store({ kind: "comment", accountId: ig, network: "instagram", ...(await under("Five bays, five sites", ig)), remoteId: "practice:instagram:larkmoorsupply:c-quinn-1", url: "https://practice.invalid/instagram/larkmoorsupply/c-quinn-1", words: "That goods-in dock is ours! Tag us next time.", author: { name: "Quinn Marlow", handle: "quinn.marlow", key: "instagram:quinn.marlow" } }, 7 * DAY);

  if (dayton) {
    const reply = ok(await draftReply(db, tamsin, dayton, { text: "Yes: our Dayton fitter has Tuesday and Thursday free next week. Send us the address and the aisle lengths and we will book you in.", accountId: bluesky }, "screen"), "the Dayton answer");
    ok(await sendReply(db, tamsin, reply.id, { via: "screen" }), "the Dayton answer");
    // The account's script only: what else its config holds stays.
    const script = (fake: object | null) => db.execute(sql`UPDATE social_accounts SET config = (config - 'fake') || ${JSON.stringify(fake ? { fake } : {})}::jsonb WHERE id = ${bluesky}`);
    await script({ publish: ["refused"] });
    await runReplySend(db, reply.id);
    await script(null);
  }
  if (aisles) ok(await saveIdea(db, tamsin, aisles, { note: "Aisle widths by truck: everyone asks. A post or a short video of its own." }, at(4 * DAY)), "the aisles idea");
  if (walkthrough) ok(await saveIdea(db, tamsin, walkthrough, { note: "Inspections of racking we did not fit: say so on the inspection page." }, at(15 * DAY)), "the inspection idea");
  if (aisles) await markIdeaUsed(db, [aisles], at(2 * DAY));
  // Their name stays on the forgotten list, so nothing of theirs is kept again.
  if (forgotten) ok(await forgetAuthor(db, tamsin, forgotten), "forgetting Quinn");

  const [topic] = await db.select({ id: watchItems.id }).from(watchItems).where(eq(watchItems.name, "Cold store racking")).limit(1);
  if (!topic) ok(await createWatchItem(db, tamsin, { kind: "topic", name: "Cold store racking", terms: ['"cold store racking"', '"blast freezer racking"'], state: "paused" }), "the cold store topic");
}
