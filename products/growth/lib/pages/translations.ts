import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { pageDomains, pages, pageVersions } from "@/lib/db/schema";
import { env } from "@/lib/config/env";
import { endonymOf, languageLabel } from "@/lib/languages/codes";
import { holdLanguage, languagesNow } from "@/lib/languages/now";
import { translationDraftFor, useTranslationDraft } from "@/lib/studio/translate";
import { checkPage, type PageDocument } from "./document";
import { createPage, pageAddress, type PageRow } from "./pages";
import { PAGE_REFUSE } from "./words";

/**
 * A translation is a page of its own that names the base it translates; one per language, never a translation's
 * translation. The freeze, the ask and the fingerprint apply per page, untouched.
 */

export const TRANSLATION_REFUSE = {
  ofTranslation: "This page is a translation itself. Translate the page it was made from.",
  same: (code: string) => `This page is written in ${languageLabel(code)} already. Choose another language.`,
  notOn: (code: string) => `${languageLabel(code)} is not turned on. Turn it on on Settings, Writing (set_languages) first.`,
  exists: (code: string, id: string) => `This page has a ${languageLabel(code).replace(/ \(.*\)$/, "")} translation already (${id}). Open it and change it there.`,
  from: 'from is "copy" (the base\'s draft, to translate by hand) or the draft_id draft_translation answered.',
} as const;

export interface GroupPage {
  id: string;
  name: string;
  language: string;
  slug: string;
  address: string;
  live: boolean;
  publishedAt: Date | null;
  isBase: boolean;
  /** A finding, never a gate. */
  stale: boolean;
}

type Row = Pick<PageRow, "id" | "name" | "slug" | "isHome" | "language" | "translationOf" | "liveVersionId" | "publishedAt" | "createdAt" | "domainId">;

async function groupRows(dbx: DbOrTx, page: Pick<PageRow, "id" | "translationOf">): Promise<Row[]> {
  const base = page.translationOf ?? page.id;
  return dbx
    .select({ id: pages.id, name: pages.name, slug: pages.slug, isHome: pages.isHome, language: pages.language, translationOf: pages.translationOf, liveVersionId: pages.liveVersionId, publishedAt: pages.publishedAt, createdAt: pages.createdAt, domainId: pages.domainId })
    .from(pages)
    .where(and(or(eq(pages.id, base), eq(pages.translationOf, base)), isNull(pages.archivedAt)))
    .orderBy(sql`${pages.translationOf} IS NOT NULL`, asc(pages.language));
}

export async function pageGroup(dbx: DbOrTx, page: Pick<PageRow, "id" | "translationOf">): Promise<GroupPage[]> {
  const rows = await groupRows(dbx, page);
  if (rows.length <= 1) return [];
  const domainIds = [...new Set(rows.map((r) => r.domainId).filter((d): d is string => d !== null))];
  const hosts = new Map(domainIds.length ? (await dbx.select({ id: pageDomains.id, host: pageDomains.host }).from(pageDomains).where(inArray(pageDomains.id, domainIds))).map((d) => [d.id, d.host]) : []);
  const base = rows.find((r) => r.translationOf === null);
  const [baseLive] = base?.liveVersionId ? await dbx.select({ madeAt: pageVersions.madeAt }).from(pageVersions).where(eq(pageVersions.id, base.liveVersionId)).limit(1) : [];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    language: r.language,
    slug: r.slug,
    address: pageAddress(r, r.domainId ? { host: hosts.get(r.domainId) ?? "" } : null),
    live: r.liveVersionId !== null,
    publishedAt: r.publishedAt,
    isBase: r.translationOf === null,
    stale: r.translationOf !== null && baseLive !== undefined && baseLive.madeAt.getTime() > (r.publishedAt ?? r.createdAt).getTime(),
  }));
}

/**
 * Empty unless two or more are live. Only in languages the company has on: a page left live in a language turned off
 * is nobody's redirect or alternate.
 */
export async function liveLanguagesOf(dbx: DbOrTx, page: Pick<PageRow, "id" | "translationOf">, baseUrl: string = env().BASE_URL): Promise<Array<{ code: string; name: string; href: string; current: boolean; base: boolean }>> {
  const on = (await languagesNow(dbx)).on;
  const rows = (await groupRows(dbx, page)).filter((r) => r.liveVersionId !== null && on.includes(r.language));
  if (rows.length < 2) return [];
  const domainIds = [...new Set(rows.map((r) => r.domainId).filter((d): d is string => d !== null))];
  const hosts = new Map(domainIds.length ? (await dbx.select({ id: pageDomains.id, host: pageDomains.host }).from(pageDomains).where(inArray(pageDomains.id, domainIds))).map((d) => [d.id, d.host]) : []);
  return rows.map((r) => ({ code: r.language, name: endonymOf(r.language), href: pageAddress(r, r.domainId ? { host: hosts.get(r.domainId) ?? "" } : null, baseUrl), current: r.id === page.id, base: r.translationOf === null }));
}

export interface CreatePageTranslationInput {
  pageId: unknown;
  language: unknown;
  /** "copy": the base's draft, to translate by hand; or a studio translation draft's id (`draft_translation`). */
  from?: unknown;
  slug?: unknown;
}

/** A draft: nothing is live until someone publishes it. A studio draft becomes used in the same transaction. */
export async function createPageTranslation(db: Db, by: User, input: CreatePageTranslationInput): Promise<Refused | PageRow> {
  const id = typeof input.pageId === "string" ? input.pageId : "";
  const [base] = await db.select().from(pages).where(eq(pages.id, id)).limit(1);
  if (!base) return { error: PAGE_REFUSE.notFound(id) };
  if (base.archivedAt) return { error: PAGE_REFUSE.archived };
  if (base.translationOf) return { error: TRANSLATION_REFUSE.ofTranslation };
  const code = typeof input.language === "string" ? input.language.trim().toLowerCase() : "";
  const languages = await languagesNow(db);
  if (!languages.on.includes(code)) return { error: TRANSLATION_REFUSE.notOn(code || String(input.language ?? "")) };
  if (code === base.language) return { error: TRANSLATION_REFUSE.same(code) };
  const [have] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.translationOf, base.id), eq(pages.language, code))).limit(1);
  if (have) return { error: TRANSLATION_REFUSE.exists(code, have.id) };
  const from = input.from === undefined || input.from === null || input.from === "" ? "copy" : input.from;
  if (typeof from !== "string") return { error: TRANSLATION_REFUSE.from };
  return db.transaction(async (tx) => {
    // The language is held on while its translation is made: turned off meanwhile, it is refused.
    if (!(await holdLanguage(tx, code))) return { error: TRANSLATION_REFUSE.notOn(code) };
    let doc: PageDocument = base.draft;
    let draft = null;
    if (from !== "copy") {
      const found = await translationDraftFor(tx, by, from, "page", base.id, code);
      if ("error" in found) return found;
      const read = checkPage(found.document).document;
      if (!read) return { error: TRANSLATION_REFUSE.from };
      doc = read;
      draft = found.draft;
    }
    doc = { ...doc, settings: { ...doc.settings, language: code } };
    const name = `${base.name} (${endonymOf(code)})`.slice(0, 120);
    const slug = typeof input.slug === "string" && input.slug.trim() ? input.slug : `${base.slug}-${code}`.slice(0, 60);
    const inTx = tx as unknown as Db;
    let made = await createPage(inTx, by, { name, document: doc, slug, ...(base.domainId ? { domainId: base.domainId } : {}) });
    if ("error" in made && typeof input.slug !== "string") made = await createPage(inTx, by, { name, document: doc, ...(base.domainId ? { domainId: base.domainId } : {}) });
    if ("error" in made) return made;
    const [row] = await tx.update(pages).set({ language: code, translationOf: base.id }).where(eq(pages.id, made.id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "page.translation_made", targetType: "page", targetId: made.id, meta: { language: code, from: draft ? "studio" : "copy", base: base.id } });
    if (draft) await useTranslationDraft(tx, by, draft, { kind: "page", id: made.id });
    return row!;
  });
}
