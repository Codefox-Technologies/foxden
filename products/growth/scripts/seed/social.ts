import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { User } from "@/lib/auth/session";
import { images, postingSchedules, posts, postShareLinks, postTargets, socialAccounts, users, videos } from "@/lib/db/schema";
import { seriesFor } from "@/lib/social/series";
import { accountRow, connectByHand, connectPractice, markBroken, setAccountPlace } from "@/lib/social/accounts";
import { markPostedByHand } from "@/lib/social/by-hand";
import { readPostResults } from "@/lib/social/figures";
import { createPost } from "@/lib/social/posts";
import { noteFigures } from "@/lib/social/standout";
import { LEASE_MS, runPostPublish, runVideoLine } from "@/lib/social/publish";
import { runPostComment } from "@/lib/social/first-comment";
import { shortenPostLink } from "@/lib/social/shorten";
import { repeatPost } from "@/lib/social/repeats";
import { releasePost } from "@/lib/social/release";
import { queuePost } from "@/lib/social/queue";
import { setSignature, signaturesOf } from "@/lib/social/signatures";
import { addNote, listNotes } from "@/lib/social/notes";
import { addOutsideComment, createShareLink } from "@/lib/social/share-links";
import { fakeDir } from "@/lib/social/routes/fake";
import { writePracticeServiceAccounts } from "@/lib/social/routes/practice-service";
import { addServiceAccounts, chosenService, connectPracticeService } from "@/lib/social/service-accounts";
import { checkSlot } from "@/lib/social/app-checks";
import { networksOf, SERVICE_IDS } from "@/lib/social/services";
import type { NetworkId } from "@/lib/social/networks/types";
import { nextWeekly } from "@/lib/time/zones";
import { finishUpload, openUpload, putPart, updateVideo } from "@/lib/social/videos";
import { makeMp4 } from "@/lib/social/testing/mp4-fixture";
import { type SeedCtx, ZONE } from "./ctx";

/**
 * Made by name so a second run changes nothing. Every account is a practice one (handles on reserved
 * example domains): without `SOCIAL_FAKE_DIR` nothing is made, since a practice account then refuses to
 * publish.
 */

const GREY = "Mesh decks, back in stock";

export async function seedSocial(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, agent, now } = ctx;
  if (!fakeDir()) {
    console.log("Social: SOCIAL_FAKE_DIR is not set, so no practice accounts or posts were seeded.");
    return;
  }
  const ok = <T,>(v: T | { error: string }, what: string): T => {
    if (v && typeof v === "object" && "error" in v) throw new Error(`${what}: ${(v as { error: string }).error}`);
    return v as T;
  };

  // By their practice id: one there already is left exactly as it is.
  const account = async (key: string, input: Parameters<typeof connectPractice>[2]) => {
    const remoteId = `larkmoor:${key}`;
    const [have] = await db.select({ id: socialAccounts.id }).from(socialAccounts).where(and(eq(socialAccounts.remoteId, remoteId), ne(socialAccounts.state, "disconnected"))).limit(1);
    if (have) return { id: have.id, made: false };
    return { id: ok(await connectPractice(db, tamsin, { ...input, remoteId }), key).account.id, made: true };
  };
  const bluesky = await account("bluesky", { whose: "company", network: "bluesky", handle: "larkmoor-supply.example", displayName: "Larkmoor Supply Co." });
  const mastodon = await account("mastodon", { whose: "company", network: "mastodon", handle: "@larkmoor@social.larkmoor-supply.example", displayName: "Larkmoor Supply Co.", server: "social.larkmoor-supply.example" });
  // Growth warns seven days ahead and calls a passed grant ended, so Tamsin's own runs out within the week
  // and the page's in the week after, one warning at a time.
  const linkedinPage = await account("linkedin-page", { whose: "company", network: "linkedin", kind: "page", handle: "Larkmoor Supply Co.", displayName: "Larkmoor Supply Co.", tokenExpiresAt: new Date(now.getTime() + 14 * 86_400_000 - 3_600_000) });
  const facebook = await account("facebook-page", { whose: "company", network: "facebook", kind: "page", handle: "Larkmoor Supply Co.", displayName: "Larkmoor Supply Co." });
  const ownLinkedin = await account("linkedin-tamsin", { whose: "own", network: "linkedin", kind: "profile", handle: "Tamsin Reed", displayName: "Tamsin Reed", tokenExpiresAt: new Date(now.getTime() + 7 * 86_400_000 - 3_600_000) });
  const more = await seedMoreAccounts(ctx, (key, input) => account(key, input));
  await dateConnections(ctx);

  const have = new Set((await db.select({ name: posts.name }).from(posts).where(isNull(posts.ownerId))).map((p) => p.name));
  const haveOwn = new Set((await db.select({ name: posts.name }).from(posts).where(eq(posts.ownerId, tamsin.id))).map((p) => p.name));
  const pictures = Object.fromEntries((await db.select({ id: images.id, name: images.originalName }).from(images).where(inArray(images.originalName, ["stool.jpg", "inspection.jpg", "open-day.jpg", "aisle.jpg", "trade-counter.jpg", "goods-in.jpg", "team.jpg", "cold-store.jpg", "winter-floor.jpg"]))).map((i) => [i.name, i.id]));
  const picture = (file: string, alt: string) => (pictures[file] ? [{ image_id: pictures[file], alt }] : []);
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
  // A Date passed raw into a hand-written statement does not reach the driver as a timestamp.
  const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;
  const setScript = (id: string, fake: object | null) => db.update(socialAccounts).set({ config: fake ? { fake } : {} }).where(eq(socialAccounts.id, id));

  /** Written, released on the screen, published to the practice network, then dated back. */
  /** "09:00", UTC. */
  const dayAt = (ago: number, time: string) => {
    const d = daysAgo(ago);
    d.setUTCHours(Number(time.slice(0, 2)), Number(time.slice(3, 5)), 0, 0);
    return d;
  };
  const went = async (by: User, name: string, text: string, accountIds: string[], ago: number, media: Array<{ image_id: string; alt: string }> = [], whose: "company" | "me" = "company", time = "09:00") => {
    if ((whose === "me" ? haveOwn : have).has(name)) return null;
    const p = ok(await createPost(db, by, { name, text, accountIds, media, whose }), name);
    ok(await releasePost(db, by, p.id, { via: "screen" }), name);
    await runPostPublish(db, p.id);
    // An answer lost: asked again once its claim has run out (a minute past it), as the worker would.
    await runPostPublish(db, p.id, new Date(Date.now() + LEASE_MS + 60_000));
    const at = dayAt(ago, time);
    await db.execute(sql`UPDATE posts SET created_at = ${ts(new Date(at.getTime() - 26 * 3_600_000))}, updated_at = ${ts(at)}, released_at = ${ts(at)}, publish_at = ${ts(at)}, finished_at = ${ts(new Date(at.getTime() + 60_000))} WHERE id = ${p.id}`);
    await db.execute(sql`UPDATE post_targets SET first_attempt_at = ${ts(at)}, published_at = CASE WHEN published_at IS NULL THEN NULL ELSE ${ts(new Date(at.getTime() + 20_000))} END, figures_next_at = NULL WHERE post_id = ${p.id}`);
    await db.execute(sql`UPDATE audit_events SET at = ${ts(at)} WHERE target_type = 'post' AND target_id = ${p.id}`);
    return p.id;
  };

  // The Facebook Page took the first three, before Meta ended its connection.
  const published = [
    await went(tamsin, "The stool is back", "The Ridgeway packing stool is back in stock: height-adjustable, easy to wipe down, built for an eight-hour shift. Samples ship in two working days.", [bluesky.id, mastodon.id, linkedinPage.id, facebook.id], 35, picture("stool.jpg", "A packing stool with a padded seat and a footrest")),
    await went(tamsin, "Racking checks before winter", "Cold floors, heavier loads: our fitters' five racking checks before winter, from beam locks to base plates. Book a free check before the end of the month.", [bluesky.id, mastodon.id, linkedinPage.id, facebook.id], 28, picture("inspection.jpg", "A fitter kneels in an aisle, checking the racking against a tablet")),
    await went(tamsin, "Columbus showroom: open day photos", "Thank you to everyone who came to the Columbus showroom on Saturday. Photos from the day, and the date of the next one, are on our site.", [bluesky.id, mastodon.id, linkedinPage.id, facebook.id], 21, picture("open-day.jpg", "Visitors with coffee among the racking at the Columbus showroom's open day"), "company", "10:00"),
    await went(tamsin, "Our 2027 price book is coming", "Our 2027 price book goes to trade customers on 1 January. Orders placed before then keep this year's prices.", [bluesky.id, mastodon.id, linkedinPage.id], 14, [], "company", "12:00"),
    await went(tamsin, "Bay of the week: aisle 4", "Bay of the week: aisle 4 at Velmora Logistics, forty aisles of narrow-aisle racking six months on.", [bluesky.id, mastodon.id, linkedinPage.id], 8, picture("aisle.jpg", "A narrow aisle between two runs of tall racking")),
  ].filter((id): id is string => id !== null);
  if (facebook.made) {
    const fb = await accountRow(db, facebook.id);
    const on = daysAgo(4);
    const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: ZONE }).format(on);
    if (fb) await markBroken(db, fb, "revoked", `Meta ended this connection on ${day}. The person who connected it may have lost the Page or removed the app.`, on);
  }

  if (!have.has("November newsletter is out")) {
    await setScript(linkedinPage.id, { publish: ["auth"] });
    const id = await went(tamsin, "November newsletter is out", "Our November newsletter is out: winter racking checks, the new stool and the date of the spring open day.", [bluesky.id, mastodon.id, linkedinPage.id], 6, [], "company", "10:00");
    await setScript(linkedinPage.id, null);
    ok(await connectPractice(db, tamsin, { whose: "company", network: "linkedin", kind: "page", handle: "Larkmoor Supply Co.", displayName: "Larkmoor Supply Co.", remoteId: "larkmoor:linkedin-page", tokenExpiresAt: new Date(now.getTime() + 14 * 86_400_000 - 3_600_000) }), "reconnect");
    if (id) published.push(id);
  }

  // Sent, its answer lost, and LinkedIn cannot be asked about a profile's posts.
  if (!haveOwn.has("What fitters check first")) {
    await setScript(ownLinkedin.id, { publish: ["lost"], find: "cannot_tell" });
    await went(tamsin, "What fitters check first", "Twenty years of racking inspections, and the first thing I look at is still the floor. Three things our fitters check before they look up.", [ownLinkedin.id], 3, [], "me", "08:15");
    await setScript(ownLinkedin.id, null);
  }
  for (const id of published) await readPostResults(db, tamsin, id);

  const thursday = nextWeekly(now, 4, "09:00", ZONE);
  const later = async (by: User, name: string, text: string, accountIds: string[], input: { at?: Date; planned?: Date; note?: string; via?: "screen" | "tool"; whose?: "company" | "me"; madeAgo: number; media?: Array<{ image_id: string; alt: string }> }) => {
    if ((input.whose === "me" ? haveOwn : have).has(name)) return;
    const p = ok(await createPost(db, by, { name, text, accountIds, whose: input.whose ?? "company", media: input.media ?? [], ...(input.planned ? { publishAt: input.planned.toISOString() } : {}) }), name);
    if (input.at) ok(await releasePost(db, by, p.id, { via: input.via ?? "screen", at: input.at.toISOString(), ...(input.note ? { note: input.note } : {}) }), name);
    const made = daysAgo(input.madeAgo);
    await db.execute(sql`UPDATE posts SET created_at = ${ts(made)}, updated_at = ${ts(new Date(made.getTime() + 40 * 60_000))} WHERE id = ${p.id}`);
    await db.execute(sql`UPDATE audit_events SET at = ${ts(made)} WHERE target_type = 'post' AND target_id = ${p.id} AND action = 'post.created'`);
  };
  await later(tamsin, "Bay of the week: the trade counter", "Bay of the week: the trade counter at our Columbus showroom, rebuilt in a weekend with long-span shelving.", [bluesky.id, mastodon.id, linkedinPage.id], { at: thursday, madeAgo: 2, media: picture("trade-counter.jpg", "The trade counter, long-span shelving along the wall behind it") });
  await later(tamsin, "Open day: three weeks to go", "Three weeks to the spring open day at the Columbus showroom: racking demonstrations, the new stool, and coffee. Tell us you are coming.", [bluesky.id, mastodon.id], { at: nextWeekly(now, 5, "12:00", ZONE), madeAgo: 1, media: picture("team.jpg", "The Larkmoor team on the showroom floor, getting ready for the open day") });
  await later(agent, "Bay of the week: the goods-in dock", "Bay of the week: the goods-in dock at Harlow Foods, where pallet racking meets a forklift every four minutes.", [bluesky.id, mastodon.id, linkedinPage.id], {
    // Far enough ahead that it is still ahead two weeks on: it waits for a person.
    at: new Date(thursday.getTime() + 21 * 86_400_000),
    via: "tool",
    note: "Next in the Bay of the week series, from last month's site photos. LinkedIn needs a person's yes.",
    madeAgo: 0,
    media: picture("goods-in.jpg", "A goods-in dock at dusk, pallets and a forklift by the open door"),
  });
  await later(agent, "Bay of the week: the cold store", "Bay of the week: the cold store at Ridgeway Dairy, racking rated for minus twenty-five.", [bluesky.id, mastodon.id, linkedinPage.id], {
    at: new Date(thursday.getTime() + 28 * 86_400_000),
    via: "tool",
    note: "The one after: same series, the cold store photos. Check the temperature rating with the fitters first.",
    madeAgo: 0,
  });
  await later(tamsin, "Price book: what changes", "What changes in the 2027 price book, and what does not: a short list for trade customers.", [bluesky.id, mastodon.id, linkedinPage.id], { planned: nextWeekly(new Date(now.getTime() + 86_400_000), 3, "10:00", ZONE), madeAgo: 1 });
  await later(tamsin, "Fitters' tips (idea)", "An idea for January: one tip a week from the fitters.", [], { madeAgo: 5 });
  await later(tamsin, "Winter floor loads", "Floor loads in winter: what changes when the warehouse is cold, and why it matters for racking.", [ownLinkedin.id], { at: nextWeekly(now, 2, "08:30", ZONE), whose: "me", madeAgo: 1 });
  // The demo's Facebook page lost its connection, so a post cannot be released to it.
  await seedVideoPost(ctx, { accountIds: [linkedinPage.id, bluesky.id, more.youtube, more.tiktok, more.instagram], cover: pictures["aisle.jpg"] ?? null, have, title: "Fitting a bay in a day", networkOptions: { youtube: { privacy: "public" }, tiktok: { privacy: "everyone" }, instagram: { as: "reel", in_feed: true } } });

  const bay = await seriesFor(db, tamsin, "Bay of the week", 4, now);
  await db.execute(sql`UPDATE posts SET series_id = ${bay} WHERE series_id IS NULL AND owner_id IS NULL AND name LIKE 'Bay of the week:%'`);

  // On Columbus's clock; an account that has times already keeps them.
  const weekly = [1, 2, 3, 4, 5].map((d) => ({ d, m: 540 })).concat([2, 4].map((d) => ({ d, m: 780 }))).sort((a, b) => a.d - b.d || a.m - b.m);
  await db
    .insert(postingSchedules)
    .values([bluesky.id, mastodon.id, linkedinPage.id].map((accountId) => ({ accountId, zone: ZONE, times: weekly, setBy: tamsin.id })))
    .onConflictDoNothing();
  // Her Add to queue asks.
  const [jo] = await db.insert(users).values({ id: "usr_larkmoor_jo", email: "jo@larkmoor-supply.example", name: "Jo Park", role: "member" }).onConflictDoNothing().returning();
  void jo;

  const queue = async (by: User, name: string, text: string, via: "screen" | "tool", note?: string) => {
    if (have.has(name)) return;
    const p = ok(await createPost(db, by, { name, text, accountIds: [bluesky.id, mastodon.id, linkedinPage.id] }), name);
    ok(await queuePost(db, by, p.id, { via, ...(note ? { note } : {}) }), name);
  };
  await queue(tamsin, "Racking checks: book yours", "Two weeks left to book a free racking check before the end of the month. Our fitters come to you.", "screen");
  await queue(tamsin, GREY, "Galvanised mesh decks are back in stock in every bay width, for the same price. Samples in two working days.", "screen");
  await queue(agent, "Fitters' tip: base plates", "A fitters' tip: check the base plates first. A loose one shows before anything above it does.", "tool", "The next fitters' tip, at the next free posting time.");

  // Made once.
  const [stool] = await db.select({ id: posts.id }).from(posts).where(eq(posts.name, GREY)).limit(1);
  const joUser = (await db.select().from(users).where(eq(users.id, "usr_larkmoor_jo")).limit(1))[0];
  if (stool && joUser && !(await listNotes(db, tamsin, stool.id)).length) {
    ok(await addNote(db, { ...joUser, kind: "person" } as User, stool.id, { words: "@Tamsin Reed can we say 20% off until Friday?", mentionIds: [tamsin.id] }), "note");
    ok(await addNote(db, tamsin, stool.id, { words: "No discounts on LinkedIn, please. Bluesky only." }), "note");
  }

  // Made once.
  const [priceBook] = await db.select({ id: posts.id }).from(posts).where(eq(posts.name, "Price book: what changes")).limit(1);
  if (priceBook && !(await db.select({ id: postShareLinks.id }).from(postShareLinks).where(eq(postShareLinks.postId, priceBook.id)).limit(1)).length) {
    const made = ok(await createShareLink(db, tamsin, priceBook.id, { days: 14, note: "For Harlow Foods' buyer." }, "screen", now), "review link");
    if (made.url) {
      const token = made.url.slice(made.url.lastIndexOf("/") + 1);
      await addOutsideComment(db, token, { name: "Dana Ruiz, Harlow Foods", words: "Clear and short. Could you say when the new prices start?" }, "203.0.113.40", now);
    }
  }
  const [goodsIn] = await db.select({ id: posts.id }).from(posts).where(eq(posts.name, "Bay of the week: the goods-in dock")).limit(1);
  if (goodsIn && !(await db.select({ id: postShareLinks.id }).from(postShareLinks).where(eq(postShareLinks.postId, goodsIn.id)).limit(1)).length) {
    ok(await createShareLink(db, agent, goodsIn.id, { days: 7, note: "So Harlow Foods can see their dock before it goes." }, "tool", now), "review link asked");
  }

  if (!have.has("Winter stool")) {
    const p = ok(await createPost(db, tamsin, { name: "Winter stool", text: "The winter stool is here: padded, height-adjustable, built for cold warehouses.", accountIds: [bluesky.id, mastodon.id, linkedinPage.id], firstComment: "Sizes and prices: https://larkmoor-supply.example/stool" }), "Winter stool");
    // As a read card leaves it (nothing is fetched by the demo), then shortened to one of Growth's own
    // links.
    await db.update(posts).set({ link: { url: "https://larkmoor-supply.example/stool", title: "The winter stool", description: "Padded, height-adjustable, built for cold warehouses.", card_image: null, fetched_at: now.toISOString(), fetch: "ok" } }).where(eq(posts.id, p.id));
    ok(await shortenPostLink(db, tamsin, p.id, {}, "screen"), "Winter stool short link");
    ok(await releasePost(db, tamsin, p.id, { via: "screen", at: nextWeekly(now, 4, "13:00", ZONE).toISOString() }), "Winter stool");
    // Written last week and its link shortened then, so Short links (newest first) opens on a link that has
    // been clicked.
    const drafted = new Date(now.getTime() - 5 * 86_400_000);
    const shortened = new Date(drafted.getTime() + 10 * 60_000);
    await db.execute(sql`UPDATE posts SET created_at = ${ts(drafted)} WHERE id = ${p.id}`);
    await db.execute(sql`UPDATE short_links SET created_at = ${ts(shortened)}, turned_on_at = ${ts(shortened)}, updated_at = ${ts(shortened)} WHERE name = 'Post: Winter stool'`);
  }
  const commented = async (name: string, script: object | null, ago: number) => {
    if (have.has(name)) return;
    if (script) await setScript(mastodon.id, script);
    const p = ok(await createPost(db, tamsin, { name, text: `${name}: our fitters' notes from the week.`, accountIds: [bluesky.id, mastodon.id], firstComment: "The full checklist is on our site." }), name);
    ok(await releasePost(db, tamsin, p.id, { via: "screen" }), name);
    await runPostPublish(db, p.id);
    for (const a of [bluesky.id, mastodon.id]) await runPostComment(db, p.id, a);
    if (script) await setScript(mastodon.id, null);
    const at = dayAt(ago, "11:00");
    await db.execute(sql`UPDATE posts SET created_at = ${ts(new Date(at.getTime() - 3_600_000))}, released_at = ${ts(at)}, publish_at = ${ts(at)}, finished_at = ${ts(new Date(at.getTime() + 60_000))} WHERE id = ${p.id}`);
    await db.execute(sql`UPDATE post_targets SET first_attempt_at = ${ts(at)}, published_at = ${ts(new Date(at.getTime() + 20_000))}, figures_next_at = NULL WHERE post_id = ${p.id} AND published_at IS NOT NULL`);
    await db.execute(sql`UPDATE first_comments SET sent_at = ${ts(new Date(at.getTime() + 27_000))}, first_attempt_at = ${ts(new Date(at.getTime() + 25_000))} WHERE post_id = ${p.id}`);
  };
  await commented("Checklist: aisle safety", null, 12);
  await commented("Checklist: loading bays", { comment: ["refused"] }, 10);

  if (!have.has("Tip of the month")) {
    const p = ok(await createPost(db, tamsin, { name: "Tip of the month", text: "Tip of the month from our fitters: check the base plates before anything above them.", accountIds: [bluesky.id, mastodon.id] }), "Tip of the month");
    ok(await repeatPost(db, tamsin, p.id, { every: "month", times: 3, firstAt: nextWeekly(new Date(now.getTime() + 2 * 86_400_000), 5, "09:00", ZONE).toISOString(), zone: ZONE, via: "screen" }), "Tip of the month repeats");
  }

  if (!(await signaturesOf(db, [linkedinPage.id])).has(linkedinPage.id)) ok(await setSignature(db, tamsin, linkedinPage.id, "Larkmoor Supply Co. Racking, shelving and fit-outs for working warehouses."), "signature");

  // Read a week after each, spread over hours so its best hour reads 09:00.
  const archive = [
    ["09:00", 14], ["09:10", 11], ["09:05", 15], ["09:20", 12], ["09:00", 13], ["09:15", 10],
    ["12:00", 5], ["12:30", 6], ["13:00", 4], ["13:10", 5], ["16:00", 3], ["16:20", 5], ["10:30", 6], ["11:00", 4],
  ] as const;
  for (const [i, [time, likes]] of archive.entries()) {
    const id = await went(tamsin, `From the archive ${i + 1}`, `From the archive: a racking tip from the fitters, number ${i + 1}.`, [bluesky.id], 9 + i * 2, [], "company", time);
    if (id) await db.execute(sql`UPDATE post_targets SET figures = jsonb_build_object('likes', ${likes}::int, 'reposts', 1, 'replies', 0), figures_read_at = published_at + interval '8 days' WHERE post_id = ${id}`);
  }
  // Bluesky's likes as read a week on.
  for (const [name, likes] of [["The stool is back", 12], ["Racking checks before winter", 16], ["Columbus showroom: open day photos", 6], ["Our 2027 price book is coming", 5], ["Bay of the week: aisle 4", 11], ["November newsletter is out", 5]] as const)
    await db.execute(sql`UPDATE post_targets t SET figures = coalesce(t.figures, '{}'::jsonb) || jsonb_build_object('likes', ${likes}::int), figures_read_at = greatest(t.figures_read_at, t.published_at + interval '8 days') FROM posts p WHERE p.id = t.post_id AND p.name = ${name} AND p.owner_id IS NULL AND t.account_id = ${bluesky.id} AND t.state = 'published' AND t.published_at < now() - interval '7 days'`);
  // As its last planned read left them, so no post that went days ago says it was never read. Its next
  // read stays unplanned: the practice network is never read again by the worker.
  await db.execute(sql`
    UPDATE post_targets t SET
      figures = CASE t.network
        WHEN 'bluesky' THEN jsonb_build_object('likes', 3 + h.n % 9, 'reposts', h.n % 3, 'replies', h.n % 2)
        WHEN 'mastodon' THEN jsonb_build_object('favourites', 2 + h.n % 7, 'boosts', h.n % 3, 'replies', h.n % 2)
        ELSE jsonb_build_object('impressions', 180 + h.n % 240, 'members_reached', 120 + h.n % 160, 'reactions', 4 + h.n % 12, 'comments', h.n % 3, 'reposts', h.n % 2, 'clicks', 3 + h.n % 9) END,
      figures_read_at = (SELECT max(t.published_at + o) FROM unnest(ARRAY[interval '1 hour', interval '1 day', interval '7 days', interval '30 days']) o WHERE t.published_at + o <= now())
    FROM (SELECT post_id, account_id, abs(hashtext(post_id || account_id)) AS n FROM post_targets) h
    WHERE h.post_id = t.post_id AND h.account_id = t.account_id AND t.state = 'published' AND t.figures IS NULL AND t.remote_id IS NOT NULL AND t.marked_at IS NULL
      AND t.network IN ('bluesky', 'mastodon', 'linkedin') AND t.published_at <= now() - interval '1 hour'`);
  await seedStandout(ctx, bluesky.id);
  await seedSocialBreadth(ctx, { ...more, bluesky: bluesky.id, mastodon: mastodon.id, linkedinPage: linkedinPage.id }, pictures);
  await (await import("./social-audience")).seedAudience(ctx, { facebook: facebook.id, brokenDaysAgo: 4 });
}

export const STANDOUT_POST = "Racking checks before winter";

/**
 * Through the real comparison (`noteFigures`), dated to that read. Nothing goes outward. A second run
 * finds the read kept and changes nothing.
 */
async function seedStandout(ctx: Pick<SeedCtx, "db">, blueskyId: string): Promise<void> {
  const { db } = ctx;
  await db.execute(sql`
    UPDATE post_targets t SET figures_by_age = t.figures_by_age || jsonb_build_object('7d', t.figures)
    FROM posts p WHERE p.id = t.post_id AND p.name <> ${STANDOUT_POST} AND t.account_id = ${blueskyId} AND t.state = 'published'
      AND t.figures IS NOT NULL AND t.published_at < now() - interval '7 days' AND NOT (t.figures_by_age ? '7d')`);
  const [line] = await db
    .select({ postId: postTargets.postId, accountId: postTargets.accountId, network: postTargets.network, publishedAt: postTargets.publishedAt, figures: postTargets.figures })
    .from(postTargets)
    .innerJoin(posts, eq(posts.id, postTargets.postId))
    .where(and(eq(posts.name, STANDOUT_POST), isNull(posts.ownerId), eq(postTargets.accountId, blueskyId), eq(postTargets.state, "published")))
    .limit(1);
  if (!line?.publishedAt || !line.figures) return;
  const readAt = new Date(line.publishedAt.getTime() + 7 * 86_400_000 + 5 * 60_000);
  await noteFigures(db, line, line.figures, readAt);
  // Dated to the read it came from, not to the seed's run.
  await db.execute(sql`UPDATE inbox_notices SET created_at = ${readAt.toISOString()}::timestamptz WHERE group_key = ${`post-standout:${line.postId}:${line.network}`}`);
}

export const VIDEO_POST = { name: "Fitting a bay in a day", video: "Fitting a bay in a day" } as const;

/**
 * The clip is the small MP4 the video tests carry (`lib/social/testing/mp4-fixture.ts`), uploaded in
 * parts through the same store a person's upload goes to. Made by name.
 */
export async function seedVideoPost(ctx: Pick<SeedCtx, "db" | "tamsin" | "now">, input: { accountIds: string[]; cover: string | null; have: Set<string>; title?: string; networkOptions?: object }): Promise<string | null> {
  const { db, tamsin, now } = ctx;
  if (input.have.has(VIDEO_POST.name)) return null;
  const ok = <T,>(v: T | { error: string }, what: string): T => {
    if (v && typeof v === "object" && "error" in v) throw new Error(`seed: ${what}: ${(v as { error: string }).error}`);
    return v as T;
  };
  const clip = makeMp4({ mediaBytes: 300_000, seconds: 24, width: 1080, height: 1920 });
  const opened = ok(await openUpload(db, tamsin, { name: `${VIDEO_POST.video}.mp4`, bytes: clip.length, mime: "video/mp4" }), "the video");
  ok(await putPart(db, tamsin, opened.video.id, 0, clip), "the video");
  ok(await finishUpload(db, tamsin, opened.video.id), "the video");
  ok(await updateVideo(db, tamsin, opened.video.id, { alt: "A fitter bolting the first beam of a pallet racking bay, then the full bay loaded by the end of the day", ...(input.cover ? { cover: { imageId: input.cover } } : {}) }), "the video");
  const post = ok(await createPost(db, tamsin, { name: VIDEO_POST.name, text: "One bay, one day: our fitters put up a full pallet racking bay between breakfast and the afternoon delivery. Watch it go up.", accountIds: input.accountIds, video: opened.video.id, ...(input.title ? { title: input.title } : {}), ...(input.networkOptions ? { networkOptions: input.networkOptions } : {}) }), VIDEO_POST.name);
  ok(await releasePost(db, tamsin, post.id, { via: "screen", at: nextWeekly(now, 3, "10:30", ZONE).toISOString() }), VIDEO_POST.name);
  const made = new Date(now.getTime() - 86_400_000);
  await db.execute(sql`UPDATE videos SET created_at = ${made.toISOString()}::timestamptz WHERE id = ${opened.video.id}`);
  await db.execute(sql`UPDATE posts SET created_at = ${made.toISOString()}::timestamptz, updated_at = ${new Date(made.getTime() + 30 * 60_000).toISOString()}::timestamptz WHERE id = ${post.id}`);
  return post.id;
}

type AccountMaker = (key: string, input: Parameters<typeof connectPractice>[2]) => Promise<{ id: string; made: boolean }>;

/** Before the first post on each. A second run sets the same days. */
const CONNECTED_DAYS_AGO: Readonly<Record<string, number>> = {
  "larkmoor:bluesky": 142,
  "larkmoor:mastodon": 138,
  "larkmoor:linkedin-page": 121,
  "larkmoor:facebook-page": 117,
  "larkmoor:linkedin-tamsin": 96,
  "larkmoor:instagram": 74,
  "larkmoor:x": 61,
  "larkmoor:threads": 61,
  "larkmoor:youtube": 58,
  "larkmoor:tiktok": 52,
  "larkmoor:pinterest": 47,
  "larkmoor:google-business": 44,
  "larkmoor:telegram": 39,
  "larkmoor:discord": 39,
  "larkmoor:slack": 33,
  "by-hand:whatsapp channel:larkmoor supply": 27,
  "by-hand:reddit:u/tamsin_reed_racks": 19,
};

async function dateConnections({ db, now }: Pick<SeedCtx, "db" | "now">): Promise<void> {
  const service = new Date(now.getTime() - 64 * 86_400_000);
  await db.execute(sql`UPDATE social_clients SET set_at = ${service.toISOString()}::timestamptz, checked_at = CASE WHEN checked_at IS NULL THEN NULL ELSE ${new Date(service.getTime() + 60_000).toISOString()}::timestamptz END WHERE network = 'service'`);
  for (const [remoteId, ago] of Object.entries(CONNECTED_DAYS_AGO)) {
    const at = new Date(now.getTime() - ago * 86_400_000);
    at.setUTCHours(10, 15 + (ago % 40), 0, 0);
    const rows = await db.select({ id: socialAccounts.id }).from(socialAccounts).where(and(eq(socialAccounts.remoteId, remoteId), ne(socialAccounts.state, "disconnected")));
    for (const r of rows) {
      await db.execute(sql`UPDATE social_accounts SET connected_at = ${at.toISOString()}::timestamptz WHERE id = ${r.id}`);
      await db.execute(sql`UPDATE audit_events SET at = ${at.toISOString()}::timestamptz WHERE target_type = 'social_account' AND target_id = ${r.id} AND action = 'social.account_connected'`);
    }
  }
}

/**
 * The practice service answers from the practice network's folder: nothing leaves the box. These
 * networks are kept direct or by hand; the others it reaches are accounts through it. A second run adds
 * nothing.
 */
const KEPT_OFF_THE_SERVICE: readonly NetworkId[] = ["linkedin", "facebook", "instagram", "reddit"];
const THROUGH_SERVICE: Partial<Record<NetworkId, { name: string; kind?: "page"; boards?: Array<{ id: string; name: string }> }>> = {
  threads: { name: "@larkmoorsupply" },
  x: { name: "@larkmoorsupply" },
  tiktok: { name: "@larkmoorsupply" },
  youtube: { name: "@LarkmoorSupply" },
  pinterest: { name: "larkmoorsupply", boards: [{ id: "Warehouse racking ideas", name: "Warehouse racking ideas" }, { id: "Cold store racking", name: "Cold store racking" }] },
  google_business: { name: "Larkmoor Supply Co., Columbus showroom", kind: "page" },
  telegram: { name: "Larkmoor trade news", kind: "page" },
  discord: { name: "Larkmoor installers, #announcements", kind: "page" },
  slack: { name: "Larkmoor partners, #news", kind: "page" },
};

export async function seedServiceAccounts(ctx: Pick<SeedCtx, "db" | "tamsin">): Promise<Map<NetworkId, string>> {
  const { db, tamsin } = ctx;
  const ok = <T,>(v: T | { error: string }, what: string): T => {
    if (v && typeof v === "object" && "error" in v) throw new Error(`seed: ${what}: ${(v as { error: string }).error}`);
    return v as T;
  };
  const service = SERVICE_IDS[0]!;
  if (!(await chosenService(db))) {
    ok(await connectPracticeService(db, tamsin, service), "the practice posting service");
    ok(await checkSlot(db, tamsin, "service"), "the practice posting service's check");
  }
  const reached = networksOf(service).filter((n) => !KEPT_OFF_THE_SERVICE.includes(n));
  const keyOf = (n: NetworkId) => `larkmoor:${n === "google_business" ? "google-business" : n}`;
  writePracticeServiceAccounts(
    service,
    reached.map((n) => {
      const a = THROUGH_SERVICE[n] ?? { name: "Larkmoor Supply Co." };
      return { id: keyOf(n), network: n, name: a.name, ...(a.kind ? { kind: a.kind } : {}), ...(a.boards ? { boards: a.boards } : {}) };
    }),
  );
  const live = () => db.select({ id: socialAccounts.id, remoteId: socialAccounts.remoteId, network: socialAccounts.network }).from(socialAccounts).where(and(eq(socialAccounts.route, "service"), isNull(socialAccounts.ownerId), ne(socialAccounts.state, "disconnected")));
  const had = await live();
  const missing = reached.map(keyOf).filter((k) => !had.some((h) => h.remoteId === k));
  if (missing.length) ok(await addServiceAccounts(db, tamsin, missing), "the accounts through the posting service");
  return new Map((await live()).map((a) => [a.network, a.id]));
}

/** Made by their ids: a second run finds each and changes nothing. */
export async function seedMoreAccounts(ctx: Pick<SeedCtx, "db" | "tamsin">, account: AccountMaker) {
  const { db, tamsin } = ctx;
  const ok = <T,>(v: T | { error: string }, what: string): T => {
    if (v && typeof v === "object" && "error" in v) throw new Error(`seed: ${what}: ${(v as { error: string }).error}`);
    return v as T;
  };
  type Input = Parameters<typeof connectPractice>[2];
  const co = (network: Input["network"], handle: string, kind: Input["kind"] = "profile"): Input => ({ whose: "company", network, kind, handle, displayName: "Larkmoor Supply Co." });
  const instagram = (await account("instagram", co("instagram", "@larkmoorsupply"))).id;
  const through = await seedServiceAccounts(ctx);
  const via = (n: NetworkId): string => {
    const id = through.get(n);
    if (!id) throw new Error(`seed: the posting service reaches no ${n} account`);
    return id;
  };
  const ids = { instagram, threads: via("threads"), x: via("x"), tiktok: via("tiktok"), youtube: via("youtube"), pinterest: via("pinterest"), googleBusiness: via("google_business"), telegram: via("telegram"), discord: via("discord"), slack: via("slack") };
  // Found by the id connectByHand gives them, so a second run adds no account and no activity entry.
  const byHand = async (remoteId: string, input: Parameters<typeof connectByHand>[2]) => {
    const [have] = await db.select({ id: socialAccounts.id }).from(socialAccounts).where(and(eq(socialAccounts.remoteId, remoteId), ne(socialAccounts.state, "disconnected"))).limit(1);
    return have ? have.id : ok(await connectByHand(db, tamsin, input), remoteId).account.id;
  };
  const whatsapp = await byHand("by-hand:whatsapp channel:larkmoor supply", { whose: "company", network: "other", networkName: "WhatsApp Channel", handle: "Larkmoor Supply" });
  const reddit = await byHand("by-hand:reddit:u/tamsin_reed_racks", { whose: "own", network: "reddit", handle: "u/tamsin_reed_racks" });
  for (const [id, place] of [[ids.pinterest, "Warehouse racking ideas"], [reddit, "warehousing"]] as const) {
    const row = await accountRow(db, id);
    if (row && !row.config.place) ok(await setAccountPlace(db, tamsin, id, place), place);
  }
  return { ...ids, whatsapp, reddit };
}

/** Each made once, by name. */
async function seedSocialBreadth(ctx: SeedCtx, a: Awaited<ReturnType<typeof seedMoreAccounts>> & { bluesky: string; mastodon: string; linkedinPage: string }, pictures: Record<string, string>): Promise<void> {
  const { db, tamsin, agent, now } = ctx;
  const ok = <T,>(v: T | { error: string }, what: string): T => {
    if (v && typeof v === "object" && "error" in v) throw new Error(`seed: ${what}: ${(v as { error: string }).error}`);
    return v as T;
  };
  const named = async (owner: string | null) => new Set((await db.select({ name: posts.name }).from(posts).where(owner ? eq(posts.ownerId, owner) : isNull(posts.ownerId))).map((p) => p.name));
  const have = await named(null);
  const haveOwn = await named(tamsin.id);
  const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;
  const pic = (file: string, alt: string) => (pictures[file] ? [{ image_id: pictures[file], alt }] : []);
  const at = (days: number, time: string) => {
    const d = new Date(now.getTime() + days * 86_400_000);
    d.setUTCHours(Number(time.slice(0, 2)), Number(time.slice(3, 5)), 0, 0);
    return d;
  };
  const script = (id: string, fake: object | null) => db.execute(sql`UPDATE social_accounts SET config = (config - 'fake') || ${JSON.stringify(fake ? { fake } : {})}::jsonb WHERE id = ${id}`);
  type Input = Parameters<typeof createPost>[2] & { name: string };

  // Uploaded in parts as a person's is.
  const video = async (name: string, shape: { seconds: number; width: number; height: number }, alt: string, cover: string, madeAgo: number) => {
    const [had] = await db.select({ id: videos.id }).from(videos).where(inArray(videos.name, [name, `${name}.mp4`])).limit(1);
    if (had) return had.id;
    const clip = makeMp4({ mediaBytes: 300_000, ...shape });
    const opened = ok(await openUpload(db, tamsin, { name: `${name}.mp4`, bytes: clip.length, mime: "video/mp4" }), name);
    ok(await putPart(db, tamsin, opened.video.id, 0, clip), name);
    ok(await finishUpload(db, tamsin, opened.video.id), name);
    ok(await updateVideo(db, tamsin, opened.video.id, { alt, ...(pictures[cover] ? { cover: { imageId: pictures[cover] } } : {}) }), name);
    await db.execute(sql`UPDATE videos SET created_at = ${ts(new Date(now.getTime() - madeAgo * 86_400_000))} WHERE id = ${opened.video.id}`);
    return opened.video.id;
  };

  /** Released on the screen, published to the practice network (or due by hand), then dated back. */
  const went = async (input: Input, ago: number, time: string, opts: { mark?: { url?: string } } = {}) => {
    if ((input.whose === "me" ? haveOwn : have).has(input.name)) return null;
    const p = ok(await createPost(db, tamsin, input), input.name);
    ok(await releasePost(db, tamsin, p.id, { via: "screen" }), input.name);
    await runPostPublish(db, p.id);
    // Each line that uploads a video goes as its own job on the worker's video lane: run here as the worker
    // would.
    if (input.video) for (const id of input.accountIds as string[]) await runVideoLine(db, p.id, id);
    // A first comment on a direct account goes as its own job once the post is there (through the service it
    // rode with the post).
    if (input.firstComment) for (const id of input.accountIds as string[]) await runPostComment(db, p.id, id);
    if (opts.mark) for (const id of input.accountIds as string[]) ok(await markPostedByHand(db, tamsin, p.id, id, { ...opts.mark, via: "screen" }), input.name);
    const when = at(-ago, time);
    await db.execute(sql`UPDATE posts SET created_at = ${ts(new Date(when.getTime() - 26 * 3_600_000))}, updated_at = ${ts(when)}, released_at = ${ts(when)}, publish_at = ${ts(when)}, finished_at = CASE WHEN finished_at IS NULL THEN NULL ELSE ${ts(new Date(when.getTime() + 60_000))} END WHERE id = ${p.id}`);
    await db.execute(sql`UPDATE post_targets SET first_attempt_at = ${ts(when)}, published_at = CASE WHEN published_at IS NULL THEN NULL WHEN marked_at IS NULL THEN ${ts(new Date(when.getTime() + 20_000))} ELSE ${ts(new Date(when.getTime() + 40 * 60_000))} END, marked_at = CASE WHEN marked_at IS NULL THEN NULL ELSE ${ts(new Date(when.getTime() + 40 * 60_000))} END, figures_next_at = NULL WHERE post_id = ${p.id}`);
    await db.execute(sql`UPDATE first_comments SET sent_at = CASE WHEN sent_at IS NULL THEN NULL ELSE ${ts(new Date(when.getTime() + 27_000))} END, first_attempt_at = CASE WHEN first_attempt_at IS NULL THEN NULL ELSE ${ts(new Date(when.getTime() + 25_000))} END WHERE post_id = ${p.id}`);
    await db.execute(sql`UPDATE audit_events SET at = ${ts(when)} WHERE target_type = 'post' AND target_id = ${p.id}`);
    return p.id;
  };

  /** Scheduled at `at` (or, by the assistant, waiting for a person), or a draft. */
  const later = async (input: Input, opts: { at?: Date; by?: User; via?: "screen" | "tool"; note?: string; madeAgo: number }) => {
    if ((input.whose === "me" ? haveOwn : have).has(input.name)) return;
    const by = opts.by ?? tamsin;
    const p = ok(await createPost(db, by, input), input.name);
    if (opts.at) ok(await releasePost(db, by, p.id, { via: opts.via ?? "screen", at: opts.at.toISOString(), ...(opts.note ? { note: opts.note } : {}) }), input.name);
    const made = new Date(now.getTime() - opts.madeAgo * 86_400_000);
    await db.execute(sql`UPDATE posts SET created_at = ${ts(made)}, updated_at = ${ts(new Date(made.getTime() + 40 * 60_000))} WHERE id = ${p.id}`);
    await db.execute(sql`UPDATE audit_events SET at = ${ts(made)} WHERE target_type = 'post' AND target_id = ${p.id} AND action = 'post.created'`);
  };

  const gone: Array<string | null> = [];
  const tag = "\n\n#warehouse #racking #warehousesafety";

  gone.push(
    await went(
      {
        name: "Spring open day: save the date",
        text: "Save the date: the spring open day at our Columbus showroom is on Thursday 19 March. Racking demonstrations, the new packing stool, our fitters on hand all day, and coffee. Tell us you are coming and we will keep you a parking space.",
        versions: {
          x: "Spring open day at our Columbus showroom, Thursday 19 March: racking demos, the new stool, our fitters, and coffee. Tell us you are coming.",
          instagram: `Save the date: Thursday 19 March, the spring open day at our Columbus showroom. Racking demos, the new packing stool and our fitters all day.${tag} #openday`,
          google_business: "Spring open day, Thursday 19 March, at the showroom: racking demonstrations, the new packing stool and our fitters on hand all day.",
        },
        accountIds: [a.bluesky, a.mastodon, a.linkedinPage, a.instagram, a.threads, a.x, a.googleBusiness, a.telegram],
        media: pic("open-day.jpg", "Visitors with coffee among the racking at the Columbus showroom's open day"),
        // On every network that takes one (Google and Telegram do not).
        firstComment: "Parking and directions: https://larkmoor-supply.example/open-day",
        firstCommentVersions: { google_business: "", telegram: "" },
      },
      12,
      "09:30",
    ),
  );
  gone.push(await went({ name: "Pin: a narrow-aisle layout", title: "Narrow-aisle racking for a small warehouse", text: "A narrow-aisle layout fits up to 40% more pallets in the same floor space. How one customer laid out forty aisles, and what the reach truck decided.", accountIds: [a.pinterest], media: pic("aisle.jpg", "A narrow aisle between two runs of tall racking") }, 16, "15:00"));
  const inspection = await video("How we inspect a racking run", { seconds: 95, width: 1920, height: 1080 }, "A fitter walks a racking run, checking base plates, uprights, beams and load signs in turn", "inspection.jpg", 19);
  gone.push(
    await went(
      {
        name: "How we inspect a racking run",
        title: "How we inspect a racking run",
        text: "How our fitters inspect a racking run, in a minute and a half: base plates first, then uprights, beams, locks and load signs. The same checks we do on every free inspection.",
        accountIds: [a.youtube, a.linkedinPage, a.bluesky, a.x],
        video: inspection,
        networkOptions: { youtube: { privacy: "public" } },
        firstComment: "Book a free inspection of your own racking: https://larkmoor-supply.example/inspections",
      },
      18,
      "11:00",
    ),
  );
  gone.push(
    await went(
      {
        name: "Five bays, five sites",
        text: "Five bays, five sites: narrow-aisle racking at Velmora Logistics, a goods-in dock at Harlow Foods, the cold store at Ridgeway Dairy, our own trade counter, and an inspection in progress. Which one looks like your warehouse?",
        versions: { instagram: `Five bays, five sites. Swipe through: narrow aisles, a goods-in dock, a cold store at minus twenty-five, our trade counter, and an inspection.${tag}` },
        accountIds: [a.instagram, a.linkedinPage, a.threads],
        media: [
          ...pic("aisle.jpg", "A narrow aisle between two runs of tall racking"),
          ...pic("goods-in.jpg", "A goods-in dock at dusk, pallets and a forklift by the open door"),
          ...pic("cold-store.jpg", "Racking in a cold store, frost on the beams"),
          ...pic("trade-counter.jpg", "The trade counter, long-span shelving along the wall behind it"),
          ...pic("inspection.jpg", "A fitter kneels in an aisle, checking the racking against a tablet"),
        ],
      },
      9,
      "13:00",
    ),
  );
  const aisle = await video("Ten seconds down aisle 4", { seconds: 12, width: 1080, height: 1920 }, "A walk down a narrow aisle between two runs of tall pallet racking", "aisle.jpg", 7);
  gone.push(
    await went(
      {
        name: "Ten seconds down aisle 4",
        title: "Ten seconds down aisle 4",
        text: "Ten seconds down aisle 4 at Velmora Logistics: forty aisles of narrow-aisle racking, six months on, and not a dent in sight.",
        versions: { instagram: `Ten seconds down aisle 4. Forty aisles, six months on, not a dent.${tag}`, tiktok: "Ten seconds down aisle 4. Forty aisles, six months on, not a dent. #warehouse #racking" },
        accountIds: [a.tiktok, a.instagram, a.youtube, a.x, a.threads, a.pinterest],
        video: aisle,
        firstComment: "Aisle widths by reach truck, in one table: https://larkmoor-supply.example/aisles",
        // Pinterest takes none through the service.
        firstCommentVersions: { pinterest: "" },
        networkOptions: { tiktok: { privacy: "everyone" }, youtube: { privacy: "public" }, instagram: { as: "reel", in_feed: true } },
      },
      6,
      "17:00",
    ),
  );
  gone.push(
    await went(
      {
        name: "Price book 2027: what trade customers keep",
        text: "The 2027 price book goes to trade customers on 1 January. Orders placed before then keep this year's prices, and every quote we have sent stays good for 30 days. Ask your account manager for the full list.",
        versions: { x: "2027 price book: out 1 January. Order before then and keep this year's prices; quotes stay good for 30 days.", slack: "For our partners: the 2027 price book starts on 1 January. Orders before then keep this year's prices, and quotes stay good for 30 days." },
        accountIds: [a.bluesky, a.mastodon, a.linkedinPage, a.x, a.threads, a.telegram, a.discord, a.slack],
      },
      5,
      "12:00",
    ),
  );
  gone.push(await went({ name: "Trade counter: Saturday mornings", text: "The Columbus trade counter now opens on Saturdays, 8 to 12. Collect stock, bring a drawing for a quick layout, or just come for the coffee.", accountIds: [a.googleBusiness], media: pic("trade-counter.jpg", "The trade counter, long-span shelving along the wall behind it") }, 3, "08:00"));
  // A refusal leaves the account connected; a lost right would break it.
  if (!have.has("Christmas trade counter hours")) {
    await script(a.telegram, { publish: ["refused"] });
    await script(a.discord, { publish: ["refused"] });
    await went({ name: "Christmas trade counter hours", text: "Christmas hours: the trade counter closes at noon on 24 December and opens again on 2 January. Phone orders as usual.", accountIds: [a.telegram, a.discord] }, 2, "16:00");
    await script(a.telegram, null);
    await script(a.discord, null);
  }
  await went({ name: "WhatsApp: open day reminder", text: "Spring open day, Thursday 19 March, at the Columbus showroom. Reply here and we will keep you a parking space.", accountIds: [a.whatsapp], media: pic("open-day.jpg", "Visitors with coffee among the racking at the Columbus showroom's open day") }, 11, "10:15", { mark: {} });
  await went({ name: "WhatsApp: Saturday trade counter", text: "New: the trade counter opens on Saturdays, 8 to 12, from this week.", accountIds: [a.whatsapp] }, 1, "09:00");
  await went(
    {
      name: "Reddit: what a racking inspector checks",
      whose: "me",
      title: "Racking inspector here: what we check first, and what you can check yourself",
      text: "Twenty years of racking inspections. The first thing I look at is the floor and the base plates, then the uprights at forklift height, then the beam locks. Three of those you can check yourself on a Monday morning; happy to answer questions.",
      accountIds: [a.reddit],
    },
    10,
    "19:00",
    { mark: { url: "https://www.reddit.com/r/warehousing/comments/1h7larkm/racking_inspector_here/" } },
  );
  for (const id of gone) if (id) await readPostResults(db, tamsin, id);

  await later({ name: "Price book: three weeks left", text: "Three weeks left to order at this year's prices: the 2027 price book starts on 1 January. Quotes we have sent stay good for 30 days.", versions: { x: "Three weeks left at this year's prices: the 2027 price book starts 1 January." }, accountIds: [a.x, a.threads, a.linkedinPage], byHand: [a.threads] }, { at: at(1, "10:00"), madeAgo: 1 });
  await later({ name: "WhatsApp: what to bring on open day", text: "Coming to the open day? Bring a floor plan or a photo of the aisle you want to change, and our fitters will sketch it with you.", accountIds: [a.whatsapp] }, { at: at(2, "18:00"), madeAgo: 1 });
  const plates = await video("Base plates in twenty seconds", { seconds: 20, width: 1080, height: 1920 }, "A fitter points at a base plate, then tightens its anchor bolt", "inspection.jpg", 0);
  await later(
    { name: "Fitters' tip as a reel", title: "Base plates in twenty seconds", text: "A fitters' tip in twenty seconds: check the base plates first. A loose one shows before anything above it does.", accountIds: [a.tiktok, a.instagram], video: plates, networkOptions: { tiktok: { privacy: "everyone" }, instagram: { as: "reel", in_feed: true } } },
    { at: at(17, "12:30"), by: agent, via: "tool", note: "The base plates tip as a reel for TikTok and Instagram, cut from the fitters' clip. It waits for a person's yes.", madeAgo: 0 },
  );
  const countdown = await video("Open day countdown", { seconds: 15, width: 1080, height: 1920 }, "The showroom floor being set up for the open day, in fast motion", "team.jpg", 1);
  await later({ name: "Open day countdown", text: "Two weeks to the spring open day. See you at the Columbus showroom.", accountIds: [a.instagram, a.tiktok], video: countdown, networkOptions: { instagram: { as: "story" }, tiktok: { privacy: "everyone" } } }, { at: at(4, "08:00"), madeAgo: 1 });
  await later({ name: "Reddit: ask me about pallet racking loads", whose: "me", title: "I inspect pallet racking for a living: ask me about loads, beams and base plates", text: "I inspect pallet racking for a living. Ask me anything about load signs, beam heights or what a forklift strike does to an upright, and I will answer through the evening.", accountIds: [a.reddit] }, { at: at(6, "19:30"), madeAgo: 1 });
  await later({ name: "Google: open day this month", text: "The spring open day is on Thursday 19 March at the showroom: racking demonstrations and our fitters on hand all day.", accountIds: [a.googleBusiness], media: pic("open-day.jpg", "Visitors with coffee among the racking at the Columbus showroom's open day") }, { at: at(8, "09:00"), madeAgo: 2 });
  await later({ name: "Pin: cold store racking", title: "Cold store racking rated for minus twenty-five", text: "Racking for a cold store, rated for minus twenty-five: what changes in the steel, the beams and the floor fixings.", accountIds: [a.pinterest, a.instagram], media: pic("cold-store.jpg", "Racking in a cold store, frost on the beams") }, { at: at(9, "15:00"), madeAgo: 2 });
  await later({ name: "January stock list", text: "The January stock list is out: what is in the Columbus warehouse now, and what ships from the factory in two to three weeks.", accountIds: [a.telegram, a.discord, a.slack] }, { at: at(12, "07:30"), madeAgo: 0 });
  await later({ name: "Winter floor loads, the short version", text: "Cold floors crack before racking does. The short version of our winter floor loads note.", accountIds: [a.x, a.threads, a.bluesky], media: pic("winter-floor.jpg", "A warehouse floor in winter, a hairline crack beside a base plate") }, { at: at(13, "13:00"), madeAgo: 0 });
  await later({ name: "Open day: one week to go", text: "One week to the spring open day at the Columbus showroom: racking demonstrations all day, the new packing stool, and our fitters on hand to sketch your aisles. Parking is free; tell us you are coming.", versions: { x: "One week to the spring open day in Columbus: racking demos, the new stool, our fitters. Free parking." }, accountIds: [a.bluesky, a.mastodon, a.linkedinPage, a.instagram, a.threads, a.x, a.telegram, a.slack], media: pic("team.jpg", "The Larkmoor team on the showroom floor, getting ready for the open day") }, { madeAgo: 0 });
  // The inspection video is too long for Google (30 seconds at most).
  await later({ name: "Inspection walkthrough for Google", title: "How we inspect a racking run", text: "How our fitters inspect a racking run: the same checks we do on every free inspection.", accountIds: [a.googleBusiness, a.youtube], video: inspection, networkOptions: { youtube: { privacy: "unlisted" } } }, { madeAgo: 1 });
}

/**
 * Run after listening and the blog have seeded (`LATE_SEEDS`). Each made once (its source key), so a
 * second run adds none.
 */
export async function seedSocialLate(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, now } = ctx;
  const { blogPosts, listeningFeeds, postFeeds } = await import("@/lib/db/schema");
  const { desc, isNotNull } = await import("drizzle-orm");
  const { runBlogDraft, runFeedDraft, setPostFeed } = await import("@/lib/social/feed-drafts");
  const company = await db.select({ id: socialAccounts.id, network: socialAccounts.network }).from(socialAccounts).where(and(isNull(socialAccounts.ownerId), inArray(socialAccounts.network, ["bluesky", "mastodon"]), isNull(socialAccounts.disconnectedAt)));
  if (!company.length) return;
  const accountIds = company.map((a) => a.id);
  const ok = <T,>(v: T | { error: string }, what: string): T => {
    if (v && typeof v === "object" && "error" in v) throw new Error(`social seed (${what}): ${(v as { error: string }).error}`);
    return v as T;
  };
  // Switched on once: a second run finds it on and writes no second "set" entry in the activity log.
  const [blogOn] = await db.select({ id: postFeeds.id }).from(postFeeds).where(and(eq(postFeeds.kind, "blog"), eq(postFeeds.isOn, true))).limit(1);
  if (!blogOn) ok(await setPostFeed(db, tamsin, { kind: "blog" }, { isOn: true, accountIds, wordsBefore: "New on the blog:" }, "screen", now), "blog source");
  const since = new Date(now.getTime() - 60 * 86_400_000);
  await db.update(postFeeds).set({ seenSince: since }).where(eq(postFeeds.kind, "blog"));
  const [live] = await db.select({ id: blogPosts.id }).from(blogPosts).where(isNotNull(blogPosts.liveVersionId)).orderBy(desc(blogPosts.firstPublishedAt)).limit(1);
  if (live) await runBlogDraft(db, live.id, now);
  const [feed] = await db.select().from(listeningFeeds).where(eq(listeningFeeds.url, "https://warehouse-weekly.example/feed")).limit(1);
  if (!feed) return;
  const [feedOn] = await db.select({ id: postFeeds.id }).from(postFeeds).where(and(eq(postFeeds.feedId, feed.id), eq(postFeeds.isOn, true))).limit(1);
  const source = feedOn ?? ok(await setPostFeed(db, tamsin, { kind: "feed", feedId: feed.id }, { isOn: true, accountIds, wordsBefore: "Worth a read:", perDay: 2 }, "screen", now), "feed source");
  for (const [n, title, summary] of [
    [1, "Larkmoor opens its Columbus showroom", "The racking supplier's new Columbus showroom puts a working trade counter beside its long-span shelving."],
    [2, "Narrow aisles: what the truck decides", "A reach truck turns in far less room than a counterbalance one: the first of three measurements for an aisle."],
  ] as const)
    await runFeedDraft(db, source.id!, { key: `${feed.id}:ww-seed-${n}`, title, link: `https://warehouse-weekly.example/news/seed-${n}`, summary, content: `${summary} The rest of the story, as Warehouse Weekly publishes it, follows the summary in the feed.`, pictures: [] }, now);
}
