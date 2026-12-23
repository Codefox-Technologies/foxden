import { afterAll, beforeEach, expect, it, vi } from "vitest";

const SECRET = vi.hoisted(() => {
  process.env.CODEFOX_AUTH_FEED_SECRET = "growth-feed-secret-0123456789abcdef-01";
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  return process.env.CODEFOX_AUTH_FEED_SECRET;
});
const { desc, sql } = await import("drizzle-orm");
const { resetDb, closeOwner } = await import("@/lib/test/db");
const { closeDb, getDb } = await import("@/lib/db/client");
const { auditEvents, blogPosts, blogPostVersions, emailArchives, pages, pageVersions, posts, postShareLinks, resultsShares, sites, siteSurveys, surveys, topics, users } = await import("@/lib/db/schema");
const { outsideSharesAnswerSchema } = await import("@codefox/shared/contracts/outside-shares.ts");
const { outsideShareClose, outsideSharesRead } = await import("@codefox/shared/suite/admin-messages.ts");
const { adminAsks } = await import("@codefox/shared/testing/suite-door.ts");
const admin = adminAsks((await import("@/app/api/suite/call/route")).POST, "growth", SECRET);

type Kind = "public_page" | "public_form" | "page_link";
const db = getDb();
const ask = (secret?: string) => admin(outsideSharesRead, {}, secret);
const read = async () => outsideSharesAnswerSchema.parse(await (await ask()).json());
const stop = async (kind: Kind, id: string, email = "tamsin@larkmoor.test", secret = SECRET) => {
  const answer = await admin(outsideShareClose, { v: 1, app: "growth", kind, id, by: { email, name: "Tamsin Reed" } }, secret);
  return answer.ok ? ((await answer.json()) as { outcome: string }).outcome : answer.status;
};
const last = async () => (await db.select({ action: auditEvents.action, type: auditEvents.actorType, id: auditEvents.actorId, target: auditEvents.targetId }).from(auditEvents).orderBy(desc(auditEvents.at), desc(auditEvents.id)).limit(1))[0];

const day = (n: number) => new Date(Date.now() + n * 86_400_000);
const doc = {} as never;
const TOKEN = "a-digest-no-answer-may-carry";

beforeEach(async () => {
  await resetDb();
  await db.insert(users).values([{ id: "usr_tamsin", email: "tamsin@larkmoor.test", name: "Tamsin Reed", role: "member" }, { id: "usr_jonah", email: "jonah@larkmoor.test", name: "Jonah Pell", role: "member" }]);
  const page = (id: string) => ({ id, name: `Page ${id}`, slug: id.replace("_", "-"), draft: doc, publishedAt: day(-1), publishedBy: "usr_jonah", createdBy: "usr_jonah" });
  await db.transaction(async (tx) => {
    await tx.execute(sql`SET CONSTRAINTS ALL DEFERRED`);
    for (const [id, live] of [["pag_open", true], ["pag_draft", false]] as const) {
      await tx.insert(pages).values(page(id));
      if (live) {
        await tx.insert(pageVersions).values({ id: `pgv_${id}`, pageId: id, number: 1, document: doc, name: "v1", publishedAt: day(-1) });
        await tx.execute(sql`UPDATE pages SET live_version_id = ${`pgv_${id}`} WHERE id = ${id}`);
      }
      const post = id.replace("pag", "bpo");
      await tx.insert(blogPosts).values({ id: post, slug: post.replace("_", "-"), headline: `Post ${post}`, draft: doc, publishedAt: live ? day(-2) : null, firstPublishedAt: live ? day(-2) : null, publishedBy: "usr_jonah" });
      if (live) {
        await tx.insert(blogPostVersions).values({ id: `bpv_${post}`, postId: post, number: 1, document: doc, slug: post.replace("_", "-"), headline: "Post" } as never);
        await tx.execute(sql`UPDATE blog_posts SET live_version_id = ${`bpv_${post}`} WHERE id = ${post}`);
      }
    }
  });
  await db.insert(topics).values([{ id: "top_news", name: "Racking news", description: "" }, { id: "top_quiet", name: "Quiet offers", description: "" }] as never);
  await db.insert(emailArchives).values([{ topicId: "top_news", slug: "news", isOn: true, turnedOnAt: day(-3) }, { topicId: "top_quiet", slug: "offers", isOn: false }]);
  const survey = { kind: "recommend", question: "How likely?", lowLabel: "No", highLabel: "Yes", scaleMin: 0, scaleMax: 10, lowUpTo: 6, highFrom: 9, thanks: "Thanks" } as const;
  await db.insert(surveys).values([{ ...survey, id: "svy_open", name: "After delivery", linkKey: "opensurveykey", linkOnAt: day(-4), linkOnBy: "usr_jonah" }, { ...survey, id: "svy_off", name: "Off", linkKey: "offsurveykey" }]);
  await db.insert(sites).values([{ id: "sit_open", publicKey: "sitekeyopen", name: "larkmoor.test", origins: ["https://larkmoor.test"] }, { id: "sit_off", publicKey: "sitekeyoff", name: "Old site", origins: ["https://old.larkmoor.test"], switchedOffAt: day(-1) }]);
  const asked = { surveyId: "svy_open", rules: {}, onAt: day(-4.5), onBy: "usr_jonah" };
  await db.insert(siteSurveys).values([{ ...asked, id: "ssv_open", publicKey: "ssvkeyopen", siteId: "sit_open" }, { ...asked, id: "ssv_off", publicKey: "ssvkeyoff", surveyId: "svy_off", siteId: "sit_open", onAt: null, onBy: null }, { ...asked, id: "ssv_site_off", publicKey: "ssvkeysiteoff", siteId: "sit_off" }]);
  const share = { tokenSealed: "sealed", sections: ["traffic"], periods: ["30d"], fingerprint: "f", createdBy: "usr_jonah" };
  await db.insert(resultsShares).values([
    { ...share, id: "rsh_open", name: "For the board", tokenDigest: TOKEN, state: "live", releasedAt: day(-5), endsAt: day(30) },
    { ...share, id: "rsh_past", name: "Ended", tokenDigest: "d2", state: "live", releasedAt: day(-90), endsAt: day(-1) },
    { ...share, id: "rsh_waits", name: "Waits", tokenDigest: "d3", state: "waiting" },
  ]);
  await db.insert(posts).values([{ id: "pst_co", name: "Spring launch" }, { id: "pst_own", name: "My own news", ownerId: "usr_jonah" }] as never);
  await db.insert(postShareLinks).values([
    { id: "psl_co", postId: "pst_co", state: "live", tokenDigest: "d4", days: 7, endsAt: day(3), createdBy: "usr_jonah", releasedAt: day(-6) },
    { id: "psl_own", postId: "pst_own", state: "live", tokenDigest: "d5", days: 7, endsAt: day(2), createdBy: "usr_jonah", releasedAt: day(-7) },
    { id: "psl_waits", postId: "pst_co", state: "waiting", days: 7, createdBy: "usr_jonah" },
  ]);
});
afterAll(async () => { await closeOwner(); await closeDb(); });

const OPEN: Array<[Kind, string]> = [["public_page", "pag_open"], ["public_page", "bpo_open"], ["public_page", "top_news"], ["public_form", "svy_open"], ["public_form", "ssv_open"], ["page_link", "rsh_open"], ["page_link", "psl_co"], ["page_link", "psl_own"]];

it("refuses a read or a stop Admin did not sign", async () => {
  expect((await ask("another-secret-0123456789abcdef-01234")).status).toBe(401);
  expect(await stop("public_page", "pag_open", undefined, "another-secret-0123456789abcdef-01234")).toBe(401);
  expect((await read()).total).toBe(8);
});

it("lists what is open and nothing that is not, newest first, with no token, and no name for a person's own post", async () => {
  const { entries, total } = await read();
  expect(total).toBe(8);
  expect(entries.map((e) => [e.kind, e.id])).toEqual(OPEN);
  expect(entries.map((e) => e.title)).toEqual(["Page pag_open", "Post bpo_open", "Racking news: past emails", "After delivery", "After delivery on larkmoor.test", "For the board", "Spring launch", null]);
  expect(entries[0]).toMatchObject({ sharedBy: "Jonah Pell", people: null, manage: "/pages/pag_open", until: null });
  expect(entries[5]!.until).not.toBeNull();
  expect(JSON.stringify(entries)).not.toMatch(new RegExp(`${TOKEN}|sealed|opensurveykey`));
});

it("each stop closes that one thing, once, in the Owner's name", async () => {
  let left = OPEN.length;
  for (const [kind, id] of OPEN) {
    expect([id, await stop(kind, id)]).toEqual([id, "stopped"]);
    expect(await last()).toMatchObject({ type: "user", id: "usr_tamsin" });
    const now = await read();
    expect(now.total).toBe(--left);
    expect(now.entries.some((e) => e.id === id)).toBe(false);
    expect(await stop(kind, id)).toBe("already");
  }
});

it("a stopped post stays down: an update waiting for its time goes off the schedule", async () => {
  await db.execute(sql`UPDATE blog_posts SET scheduled_version_id = live_version_id, scheduled_for = now() + interval '2 days', scheduled_by = 'usr_jonah' WHERE id = 'bpo_open'`);
  expect(await stop("public_page", "bpo_open")).toBe("stopped");
  const [post] = await db.select({ live: blogPosts.liveVersionId, version: blogPosts.scheduledVersionId, at: blogPosts.scheduledFor }).from(blogPosts).where(sql`id = 'bpo_open'`);
  expect(post).toEqual({ live: null, version: null, at: null });
});

it("an Owner with no account here stops too, as Swift itself; an unknown or mismatched thing is left alone", async () => {
  for (const [kind, id] of OPEN) {
    expect(await stop(kind, id, "owner@larkmoor.test")).toBe("stopped");
    expect(await last()).toMatchObject({ type: "system", id: null });
  }
  for (const [kind, id] of [["public_page", "pag_gone"], ["page_link", "rsh_waits"], ["page_link", "psl_waits"]] as const) expect(await stop(kind, id)).toBe("already");
  for (const [kind, id] of [["public_page", "svy_open"], ["public_form", "frm_1"], ["page_link", "pag_open"]] as const) expect(await stop(kind, id)).toBe("refused");
  const [waits] = await db.select({ state: resultsShares.state }).from(resultsShares).where(sql`id = 'rsh_waits'`);
  expect(waits!.state).toBe("waiting");
});
