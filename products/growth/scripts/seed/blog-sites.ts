import { eq, inArray, sql } from "drizzle-orm";
import { forms, guides, siteCounts, sites } from "@/lib/db/schema";
import { popupFingerprint, setPopup, turnOnPopup } from "@/lib/sites/popup";
import { listTestimonials, testimonialUse } from "@/lib/feedback/testimonials";
import { createSite, updateSite } from "@/lib/sites/sites";
import type { SeedCtx } from "./ctx";

/** Run last, after the racking guide. Made by name, so a second run changes nothing. */
const NAME = "larkmoor-supply.example";
const ORIGIN = "https://www.larkmoor-supply.example";
// Both addresses the tracked site counts on (scripts/seed/revenue.ts): tracking runs only where a site
// here lists them.
const ORIGINS = ["https://www.larkmoor-supply.example", "https://larkmoor-supply.example"];

export async function seedSites(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, now } = ctx;
  let [site] = await db.select().from(sites).where(eq(sites.name, NAME)).limit(1);
  if (!site) {
    const made = await createSite(db, tamsin, { name: NAME, origins: ORIGINS, privacyUrl: "https://larkmoor-supply.example/privacy" }, { via: "screen" });
    if ("error" in made) throw new Error(`sites: ${made.error}`);
    const [newsletter] = await db.select({ id: forms.id }).from(forms).where(eq(forms.name, "Newsletter sign-up")).limit(1);
    const [guide] = await db.select({ id: guides.id }).from(guides).where(eq(guides.name, "Racking guide 2027")).limit(1);
    const shown = await updateSite(db, tamsin, made.id, { formIds: newsletter ? [newsletter.id] : [], guideIds: guide ? [guide.id] : [] }, { via: "screen" });
    if ("error" in shown) throw new Error(`sites: ${shown.error}`);
    site = shown.site;
    // Added a day before its 30 days of counts begin.
    const added = new Date(now.getTime() - 31 * 86_400_000);
    await db
      .update(sites)
      .set({ lastSeen: { [ORIGIN]: new Date(now.getTime() - 2 * 3_600_000).toISOString() }, createdAt: added, updatedAt: added })
      .where(eq(sites.id, site.id));
  }
  if (!site.popupOn && Object.keys(site.popup).length === 0 && site.guideIds[0]) {
    const set = await setPopup(
      db,
      tamsin,
      site.id,
      { guide_id: site.guideIds[0], heading: "Get the 2027 racking guide", line: "Aisle widths, beam levels and floor tolerances for narrow-aisle layouts. Free, by email.", seconds: 20, where: "except", paths: ["/contact"] },
      { via: "screen" },
    );
    if ("error" in set) throw new Error(`sites: ${set.error}`);
    const on = await turnOnPopup(db, tamsin, site.id, { via: "screen", fingerprint: popupFingerprint(set.site) });
    if ("error" in on) throw new Error(`sites: ${on.error}`);
    site = on.site;
  }
  if (site.walls.length === 0) {
    const agreed = (await listTestimonials(db, { filter: "agreed", limit: 20 })).rows.filter((t) => testimonialUse(t).ok).slice(0, 3);
    if (agreed.length) {
      const walled = await updateSite(db, tamsin, site.id, { walls: [{ name: "Home page", heading: "What our customers say", testimonialIds: agreed.map((t) => t.id), layout: "grid" }] }, { via: "screen" });
      if ("error" in walled) throw new Error(`sites: ${walled.error}`);
      site = walled.site;
    }
  }
  const [had] = await db.select({ n: sql<number>`count(*)::int` }).from(siteCounts).where(eq(siteCounts.siteId, site.id));
  if ((had?.n ?? 0) > 0) return;
  const keys = [
    ...(site.formIds.length ? await db.select({ key: forms.publicKey }).from(forms).where(inArray(forms.id, site.formIds)) : []).map((f) => ({ key: f.key, form: true })),
    ...(site.guideIds.length ? await db.select({ key: guides.publicKey }).from(guides).where(inArray(guides.id, site.guideIds)) : []).map((g) => ({ key: g.key, form: false })),
  ];
  const rows: Array<typeof siteCounts.$inferInsert> = [];
  for (let d = 0; d < 30; d++) {
    const day = new Date(now.getTime() - d * 86_400_000).toISOString().slice(0, 10);
    for (const [i, p] of keys.entries()) {
      const weekday = new Date(`${day}T12:00:00Z`).getUTCDay() % 6 !== 0;
      const drawn = (p.form ? 140 : 60) + ((d * 37 + i * 11) % 40) - (weekday ? 0 : 50);
      rows.push({ siteId: site.id, day, event: "inline", piece: p.key, count: Math.max(10, drawn) });
      if (p.form && (d * 7) % 3 !== 0) rows.push({ siteId: site.id, day, event: "signup", piece: p.key, count: 1 + ((d * 5) % 3) });
      if (!p.form && site.popupOn) {
        const shown = Math.max(8, Math.round(drawn * 0.6));
        rows.push({ siteId: site.id, day, event: "shown", piece: p.key, count: shown });
        rows.push({ siteId: site.id, day, event: "closed", piece: p.key, count: Math.round(shown * 0.82) });
      }
    }
  }
  if (rows.length) await db.insert(siteCounts).values(rows).onConflictDoNothing();
}
