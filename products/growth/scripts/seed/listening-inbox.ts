import { and, eq, isNull } from "drizzle-orm";
import { inboxNotes, mentions, posts, postTargets, socialAccounts, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { storeHeard, type Incoming } from "@/lib/listening/intake";
import type { SeedCtx } from "./ctx";

/**
 * Everyone and every outlet is made up, every handle on a reserved .example domain. Made once. What
 * Bluesky's source heard carries a practice post's id, never an AT URI, so the hourly recheck never asks
 * the real Bluesky about a made-up post.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export async function seedInbox({ db, tamsin, now }: SeedCtx): Promise<void> {
  const [made] = await db.select({ id: mentions.id }).from(mentions).where(and(eq(mentions.source, "own"), eq(mentions.remoteId, "at://did:plc:maria-santos.example/app.bsky.feed.post/3lseed1"))).limit(1);
  if (made) return;
  const company = await db
    .select({ id: socialAccounts.id, network: socialAccounts.network, remoteId: socialAccounts.remoteId })
    .from(socialAccounts)
    .where(and(isNull(socialAccounts.ownerId), eq(socialAccounts.state, "connected")));
  const bluesky = company.find((a) => a.network === "bluesky");
  const mastodon = company.find((a) => a.network === "mastodon");
  if (!bluesky || !mastodon) return;
  const owen = await person(db, "owen@larkmoor-supply.example", "Owen Hart");

  // And its Bluesky record: a reply names it as its root.
  const [post] = await db.select({ id: posts.id }).from(posts).where(and(eq(posts.name, "Bay of the week: aisle 4"), isNull(posts.ownerId))).limit(1);
  const [target] = post ? await db.select({ remoteId: postTargets.remoteId, remoteUrl: postTargets.remoteUrl }).from(postTargets).where(and(eq(postTargets.postId, post.id), eq(postTargets.accountId, bluesky.id))).limit(1) : [];
  const root = target?.remoteId ?? "at://larkmoor-supply.example/app.bsky.feed.post/aisle4";
  const parent = { remote_id: root, url: target?.remoteUrl ?? "https://bsky.app/profile/larkmoor-supply.example" };

  const at = (ago: number) => new Date(now.getTime() - ago);
  const store = async (source: string, c: Incoming, ago: number) => (await storeHeard(db, source, [c], at(ago))).stored[0]?.id ?? null;

  const maria = await store(
    "own",
    { kind: "comment", accountId: bluesky.id, network: "bluesky", postId: post?.id ?? null, parent, threadRoot: root, remoteId: "at://did:plc:maria-santos.example/app.bsky.feed.post/3lseed1", url: "https://bsky.app/profile/maria-santos.example/post/3lseed1", words: "Love this aisle. What are your lead times on the long-span shelving at the moment? We have a trade counter to fit out in January.", author: { name: "Maria Santos", handle: "maria-santos.example", url: "https://bsky.app/profile/maria-santos.example", key: "bluesky:did:plc:maria-santos.example" }, reach: { likes: 2, followers: 1240 } },
    3 * HOUR + 10 * MIN,
  );
  await store(
    "own",
    { kind: "comment", accountId: bluesky.id, network: "bluesky", postId: post?.id ?? null, parent, threadRoot: root, remoteId: "at://did:plc:dev-okafor.example/app.bsky.feed.post/3lseed2", url: "https://bsky.app/profile/dev-okafor.example/post/3lseed2", words: "We bought the shop stool off the back of one of these posts. Best thing in the workshop.", author: { name: "Dev Okafor", handle: "dev-okafor.example", url: "https://bsky.app/profile/dev-okafor.example", key: "bluesky:did:plc:dev-okafor.example" }, reach: { likes: 5, followers: 312 } },
    2 * HOUR + 40 * MIN,
  );
  await store(
    "own",
    { kind: "addressed", accountId: mastodon.id, network: "mastodon", remoteId: "https://fediverse.example/users/kit/statuses/113000000000000001", url: "https://fediverse.example/@kit/113000000000000001", visibility: "public", words: "@larkmoor do you deliver to Cincinnati, or is it collection only from Columbus?", author: { name: "Kit Arden", handle: "kit@fediverse.example", url: "https://fediverse.example/@kit", key: "mastodon:kit@fediverse.example" } },
    95 * MIN,
  );
  const unhappy = await store(
    "bluesky",
    { network: "bluesky", remoteId: "practice:bluesky:rowan-hale:3lseed3", url: "https://bsky.app/profile/rowan-hale.example/post/3lseed3", words: "Three weeks waiting on Larkmoor's racking install, no date yet. Anyone else?", author: { name: "Rowan Hale", handle: "rowan-hale.example", url: "https://bsky.app/profile/rowan-hale.example", key: "bluesky:did:plc:rowan-hale.example" }, reach: { likes: 4, reposts: 1, replies: 0, followers: 87 } },
    6 * HOUR + 20 * MIN,
  );
  await store(
    "hacker_news",
    { remoteId: "seed-hn-41000001", url: "https://news.ycombinator.com/item?id=41000001", words: "We compared RackRight and Larkmoor for our warehouse refit. Larkmoor's installers were better; RackRight was cheaper.", author: { handle: "shelfwise", key: "hacker_news:shelfwise", url: "https://news.ycombinator.com/user?id=shelfwise" }, reach: { points: 12 } },
    50 * MIN,
  );
  await store(
    "feeds",
    { remoteId: "https://warehouse-weekly.example/news/larkmoor-columbus-showroom", url: "https://warehouse-weekly.example/news/larkmoor-columbus-showroom", urlKey: "warehouse-weekly.example/news/larkmoor-columbus-showroom", title: "Larkmoor opens its Columbus showroom", words: "The racking supplier's new Columbus showroom puts a working trade counter beside its long-span shelving.", outlet: "Warehouse Weekly" },
    30 * MIN,
  );
  const rival = await store(
    "bluesky",
    { network: "bluesky", remoteId: "practice:bluesky:priya-n:3lseed4", url: "https://bsky.app/profile/priya-n.example/post/3lseed4", words: "Anyone used Northbay Storage? Thinking of switching from RackRight before our next fit-out.", author: { name: "Priya N", handle: "priya-n.example", url: "https://bsky.app/profile/priya-n.example", key: "bluesky:did:plc:priya-n.example" } },
    20 * MIN,
  );

  const answered = await store(
    "own",
    { kind: "comment", accountId: bluesky.id, network: "bluesky", postId: post?.id ?? null, parent, threadRoot: root, remoteId: "at://did:plc:sam-ellery.example/app.bsky.feed.post/3lseed5", url: "https://bsky.app/profile/sam-ellery.example/post/3lseed5", words: "Is the showroom open on Saturdays?", author: { name: "Sam Ellery", handle: "sam-ellery.example", key: "bluesky:did:plc:sam-ellery.example" } },
    2 * DAY,
  );
  const idea = await store(
    "own",
    { kind: "comment", accountId: bluesky.id, network: "bluesky", postId: post?.id ?? null, parent, threadRoot: root, remoteId: "at://did:plc:jo-marsh.example/app.bsky.feed.post/3lseed6", url: "https://bsky.app/profile/jo-marsh.example/post/3lseed6", words: "The stool is worth the price on its own. Sturdy, and it stacks.", author: { name: "Jo Marsh", handle: "jo-marsh.example", key: "bluesky:did:plc:jo-marsh.example" } },
    3 * DAY,
  );
  const aside = await store(
    "hacker_news",
    { remoteId: "seed-hn-41000002", url: "https://news.ycombinator.com/item?id=41000002", words: "Larkmoor is also a village in the Dales, if anyone is walking that way.", author: { handle: "fellwalker", key: "hacker_news:fellwalker" } },
    4 * DAY,
  );

  if (unhappy) await db.update(mentions).set({ mood: "negative", moodBy: "ai", moodAi: "negative", moodAt: at(6 * HOUR), assigneeId: owen.id, assignedBy: tamsin.id, assignedAt: at(5 * HOUR) }).where(eq(mentions.id, unhappy));
  if (maria) await db.update(mentions).set({ mood: "neutral", moodBy: "ai", moodAi: "neutral", moodAt: at(3 * HOUR) }).where(eq(mentions.id, maria));
  // The rival rule moved this one in; the alerts part makes the rule itself.
  if (rival) await db.update(mentions).set({ inInbox: true, inboxAt: at(20 * MIN), mood: "mixed", moodBy: "ai", moodAi: "mixed", moodAt: at(15 * MIN) }).where(eq(mentions.id, rival));
  if (answered) await db.update(mentions).set({ status: "done", doneBy: owen.id, doneAt: at(2 * DAY - 2 * HOUR), assigneeId: owen.id, assignedBy: tamsin.id, assignedAt: at(2 * DAY - HOUR) }).where(eq(mentions.id, answered));
  if (idea) await db.update(mentions).set({ status: "done", doneBy: tamsin.id, doneAt: at(3 * DAY - 4 * HOUR), mood: "positive", moodBy: "person", moodSetBy: tamsin.id, moodAt: at(3 * DAY - 4 * HOUR), ideaBy: tamsin.id, ideaAt: at(3 * DAY - 4 * HOUR), ideaNote: "Customers love the stool: worth a post of its own." }).where(eq(mentions.id, idea));
  if (aside) await db.update(mentions).set({ inInbox: true, inboxAt: at(4 * DAY), status: "dismissed", doneBy: tamsin.id, doneAt: at(4 * DAY - HOUR), mood: "off_topic", moodBy: "person", moodSetBy: tamsin.id, moodAt: at(4 * DAY - HOUR) }).where(eq(mentions.id, aside));
  const notes = [
    unhappy ? { id: newId("inn"), mentionId: unhappy, body: "Their install is booked for the 14th. Owen is checking with the fitting team before he answers.", byId: tamsin.id, at: at(5 * HOUR) } : null,
    maria ? { id: newId("inn"), mentionId: maria, body: "Long-span is about three weeks at the moment. Worth making her a lead.", byId: owen.id, at: at(2 * HOUR) } : null,
  ].filter((n): n is NonNullable<typeof n> => !!n);
  if (notes.length) await db.insert(inboxNotes).values(notes);
}

/** Made once, by address. */
async function person(db: SeedCtx["db"], email: string, name: string) {
  const [found] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return found ?? (await db.insert(users).values({ id: newId("usr"), email, name, role: "member" }).returning())[0]!;
}
