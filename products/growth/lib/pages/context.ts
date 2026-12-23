import { pampasOrigin, practicePampasDir } from "@/lib/forms/pampas-link";
import { readPracticePampasForms } from "@/lib/forms/practice-pampas";
import { inArray } from "drizzle-orm";
import { companyAddress } from "@/lib/company/address";
import { ownCompanyName } from "@/lib/company/name";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { images } from "@/lib/db/schema";
import { OWN_IMAGE } from "@/lib/design/document";
import { imagePath } from "@/lib/design/images";
import { confirmationCanGo } from "@/lib/forms/signup";
import { testimonialsById, testimonialUse } from "@/lib/feedback/testimonials";
import { companyBrand, workspaceProfile } from "@/lib/settings/workspace";
import { everyPageBlock, type PageDocument } from "./document";
import { formIdsOf, formViews, guideIdsOf, guideViews } from "./findings";
import { pageLogoPath } from "./logo";
import { menuForPage } from "./menus";
import { pageAddress } from "./pages";
import { testimonialIdsOf } from "./quotes";
import type { PageContext, PracticePampasFormView } from "./render";

export interface PageSite {
  company: { name: string; address: string | null; logoUrl: string | null };
  companyAccent: string | null;
  baseUrl: string;
  prefix: string;
  host: string;
  pampasOrigin: string | null;
  practicePampas?: Record<string, PracticePampasFormView> | null;
  confirmationCanGo: boolean;
}

/** Null with it off: a real Pampas's block frames it. */
export function practicePampasViews(): Record<string, PracticePampasFormView> | null {
  const dir = practicePampasDir();
  if (!dir) return null;
  return Object.fromEntries(
    readPracticePampasForms(dir).map((f) => [f.key, { title: f.title, kind: f.kind, ...(f.agreement ? { agreement: f.agreement } : {}), ...(f.questions ? { questions: f.questions } : {}) }]),
  );
}

export async function pageSite(db: Db): Promise<PageSite> {
  // The company's own name, or none: a visitor's page never wears the app's name.
  const [profile, own, address, canGo] = await Promise.all([workspaceProfile(), ownCompanyName(db), companyAddress(db), confirmationCanGo(db)]);
  const brand = profile?.brand ?? null;
  const name = (profile?.name ?? own ?? "").trim();
  const base = env().BASE_URL;
  const host = new URL(base).host;
  return {
    // The logo at the page's own address (Growth's copy of Admin's), never Admin's: a page asks nobody else for anything.
    company: { name, address, logoUrl: brand?.logoUrl ? pageLogoPath() : null },
    companyAccent: brand?.accent ?? null,
    baseUrl: base,
    prefix: `${host}/l/`,
    host,
    pampasOrigin: pampasOrigin(),
    practicePampas: practicePampasViews(),
    confirmationCanGo: canGo,
  };
}

export async function imageSizes(dbx: DbOrTx, doc: Pick<PageDocument, "blocks" | "settings">): Promise<Record<string, { width: number; height: number }>> {
  const srcs = new Set<string>();
  for (const { block } of everyPageBlock(doc)) {
    if (block.type === "image" && OWN_IMAGE.test(block.src)) srcs.add(block.src);
    if (block.type === "hero" && OWN_IMAGE.test(block.image.src)) srcs.add(block.image.src);
  }
  if (srcs.size === 0) return {};
  const names = [...srcs].map((s) => s.slice("/api/public/images/".length));
  const rows = await dbx.select({ name: images.name, width: images.width, height: images.height }).from(images).where(inArray(images.name, names));
  return Object.fromEntries(rows.map((r) => [imagePath(r.name), { width: r.width, height: r.height }]));
}

/**
 * Testimonials are read now: one withdrawn is gone from the next request. Stamps and the captcha are the serving
 * route's, per request.
 */
export async function pageContextFor(
  db: Db,
  site: PageSite,
  page: { id: string; name: string; slug: string; isHome: boolean; domainId?: string | null },
  domain: { host: string } | null,
  doc: PageDocument,
): Promise<PageContext> {
  const [forms, guides, sizes, testimonials] = await Promise.all([formViews(db, formIdsOf(doc)), guideViews(db, guideIdsOf(doc)), imageSizes(db, doc), wallTestimonials(db, doc)]);
  const menu = doc.blocks.some((b) => b.type === "menu") ? await menuForPage(db, page.domainId ?? null, page.id) : undefined;
  return {
    ...(menu ? { menu } : {}),
    name: page.name,
    company: site.company,
    companyAccent: site.companyAccent,
    baseUrl: site.baseUrl,
    address: pageAddress(page, domain, site.baseUrl),
    pageId: page.id,
    forms: Object.fromEntries(forms.map((f) => [f.id, f])),
    guides,
    pampasOrigin: site.pampasOrigin,
    practicePampas: site.practicePampas ?? null,
    images: sizes,
    testimonials,
  };
}

/** The testimonials a page's walls name that may be used now: the words agreed, the name chosen and the detail line. */
export async function wallTestimonials(db: DbOrTx, doc: PageDocument): Promise<Record<string, { words: string; name: string; detail: string }>> {
  const walls = doc.blocks.flatMap((b) => (b.type === "testimonials" ? b.testimonialIds : []));
  if (walls.length === 0) return {};
  const byId = await testimonialsById(db, testimonialIdsOf({ ...doc, blocks: doc.blocks.filter((b) => b.type === "testimonials") }));
  const out: Record<string, { words: string; name: string; detail: string }> = {};
  for (const [id, t] of byId) {
    if (!testimonialUse(t).ok) continue;
    out[id] = { words: t.text, name: t.shownAs, detail: t.nameAs === "none" ? "" : t.authorDetail };
  }
  return out;
}
