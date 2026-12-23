import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { and, eq, isNull, sql } from "drizzle-orm";
import { guides, pages, pageTests, shortLinks, siteMenus } from "@/lib/db/schema";
import { createShortLink, turnOffShortLink } from "@/lib/pages/links";
import { archiveGuide, createGuide, restoreGuide, setGuideFile } from "@/lib/guides/guides";
import type { PageDocument } from "@/lib/pages/document";
import { pageFingerprint } from "@/lib/pages/fingerprint";
import { publishSiteMenu, setSiteMenu, waitingMenus } from "@/lib/pages/menus";
import { getPage, updatePage } from "@/lib/pages/pages";
import { publishPage } from "@/lib/pages/publish";
import { startPageTest } from "@/lib/pages/tests";
import type { SeedCtx } from "./ctx";
import { seedBouncePause } from "./emails-states";

/** Run after `seedContentMore`, through the product's own functions, each piece made once. */

const DAY = 86_400_000;
const ok = <T>(v: T | { error: string }, what: string): T => {
  if (v && typeof v === "object" && "error" in v) throw new Error(`content seed (the rest), ${what}: ${(v as { error: string }).error}`);
  return v as T;
};

export async function seedContentRest(ctx: SeedCtx): Promise<void> {
  await testAsk(ctx);
  await menuAsk(ctx);
  await languagesBlock(ctx);
  await guidesAway(ctx);
  await guidePageRequests(ctx);
  await autumnLink(ctx);
  // Last: the bounces it records put addresses on the do-not-mail list, which no part above should read.
  await seedBouncePause(ctx);
}

const pageNamed = async (ctx: SeedCtx, name: string) =>
  (await ctx.db.select().from(pages).where(and(eq(pages.name, name), isNull(pages.archivedAt), isNull(pages.translationOf))).limit(1))[0] ?? null;

async function testAsk(ctx: SeedCtx): Promise<void> {
  const [test] = await ctx.db.select().from(pageTests).where(eq(pageTests.name, "Lead with what we do")).limit(1);
  if (!test || test.state !== "draft" || test.askedAt) return;
  ok(await startPageTest(ctx.db, ctx.agent, test.id, { via: "tool", note: "Half the visitors to About leave before the second line. B says what you do first; worth a fortnight." }), "Fox's ask to start the About test");
}

async function menuAsk(ctx: SeedCtx): Promise<void> {
  if ((await waitingMenus(ctx.db)).length) return;
  const guidePage = await pageNamed(ctx, "Free racking guide");
  const [menu] = await ctx.db.select().from(siteMenus).where(isNull(siteMenus.domainId)).limit(1);
  if (!guidePage?.liveVersionId || guidePage.domainId || !menu?.liveItems.length) return;
  if (menu.liveItems.some((i) => i.kind === "page" && i.pageId === guidePage.id)) return;
  const items = [...menu.liveItems.map((i) => (i.kind === "page" ? { page_id: i.pageId, label: i.label } : { href: i.href, label: i.label })), { page_id: guidePage.id, label: "Free guide" }];
  ok(await setSiteMenu(ctx.db, ctx.agent, null, items), "Fox's menu");
  ok(await publishSiteMenu(ctx.db, ctx.agent, null, { via: "tool", note: "The racking guide page gets most of its views from the site; a menu link would bring the newsletter's readers too." }), "Fox's ask to publish the menu");
}

async function languagesBlock(ctx: SeedCtx): Promise<void> {
  const page = await pageNamed(ctx, "Spring open day");
  if (!page?.liveVersionId || page.draft.blocks.some((b) => b.type === "languages")) return;
  const document = { ...page.draft, blocks: [{ type: "languages", id: "sodlangs" }, ...page.draft.blocks] } as PageDocument;
  ok(await updatePage(ctx.db, ctx.tamsin, page.id, { document }), "the open day's languages block");
  ok(await publishPage(ctx.db, ctx.tamsin, page.id, { via: "screen", fingerprint: pageFingerprint((await getPage(ctx.db, page.id))!) }), "publishing the open day with its languages");
}

async function guidesAway(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  const racking = readFileSync(resolve("scripts/seed/files/racking-guide.pdf"));
  // Each guide its own file.
  const files: Record<string, Buffer> = { "Loading bay safety": readFileSync(resolve("scripts/seed/files/loading-bay-checklist.pdf")) };
  const made = async (name: string, title: string, description: string, age: number) => {
    const bytes = files[name] ?? racking;
    const [had] = await db.select({ id: guides.id }).from(guides).where(eq(guides.name, name)).limit(1);
    if (had) return null;
    const guide = ok(await createGuide(db, tamsin, { name, title, description, fields: [], formId: "", delivery: "email" }, { via: "screen" }), name);
    ok(await setGuideFile(db, tamsin, guide.id, { bytes, name: `${title}.pdf` }, { via: "screen" }), `${name}'s file`);
    const at = new Date(ctx.now.getTime() - age * DAY);
    await db.update(guides).set({ createdAt: at, updatedAt: at }).where(eq(guides.id, guide.id));
    return guide.id;
  };
  const safety = await made("Loading bay safety", "Loading bay safety: the checklist", "The ten checks for a loading bay: dock levellers, wheel chocks, lighting and the walkway.", 60);
  if (safety) {
    ok(await archiveGuide(db, tamsin, safety), "putting Loading bay safety away");
    ok(await restoreGuide(db, tamsin, safety), "bringing Loading bay safety back");
    const off = new Date(ctx.now.getTime() - 6 * DAY);
    await db.update(guides).set({ switchedOffAt: off, updatedAt: off }).where(eq(guides.id, safety));
  }
  const mezzanine = await made("Mezzanine floors 2025", "Mezzanine floors: the 2025 guide", "Planning a mezzanine floor: loads, stairs, handrails and building control. Last year's edition.", 300);
  if (mezzanine) {
    ok(await archiveGuide(db, tamsin, mezzanine), "putting Mezzanine floors 2025 away");
    const away = new Date(ctx.now.getTime() - 40 * DAY);
    await db.update(guides).set({ archivedAt: away, updatedAt: away }).where(eq(guides.id, mezzanine));
  }
}

async function autumnLink(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  const [had] = await db.select({ id: shortLinks.id }).from(shortLinks).where(eq(shortLinks.code, "autumn-open-day")).limit(1);
  if (had) return;
  const made = ok(await createShortLink(db, tamsin, { name: "Autumn open day flyer", code: "autumn-open-day", destination: "https://larkmoor-supply.example/open-day", utmMedium: "flyer" }, "screen"), "the autumn flyer's link");
  ok(await turnOffShortLink(db, tamsin, made.id), "turning the autumn flyer's link off");
  const on = new Date(ctx.now.getTime() - 62 * DAY);
  const off = new Date(ctx.now.getTime() - 50 * DAY);
  await db.update(shortLinks).set({ createdAt: on, turnedOnAt: on, turnedOffAt: off, updatedAt: off }).where(eq(shortLinks.id, made.id));
}

/**
 * Those since the landing page went live name it, as a request made through a page's guide block does
 * (`lib/guides/request.ts`).
 */
async function guidePageRequests(ctx: SeedCtx): Promise<void> {
  const page = await pageNamed(ctx, "Free racking guide");
  if (!page?.publishedAt) return;
  await ctx.db.execute(sql`
    UPDATE guide_requests SET via = via || jsonb_build_object('id', ${page.id}::text)
    WHERE via->>'kind' = 'page' AND via->>'id' IS NULL AND created_at >= ${page.publishedAt.toISOString()}::timestamptz`);
}
