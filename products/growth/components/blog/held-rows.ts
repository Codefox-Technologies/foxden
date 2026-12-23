import { eq, inArray } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { forms, guides, pageDomains, users } from "@/lib/db/schema";
import { ACCENTS, BACKGROUNDS } from "@/lib/design/palette";
import { CATEGORY_PARTS, changeCategory, ensureBlog, heldChangeFingerprint, PUBLIC_BLOG_PARTS, type PublicBlogPart } from "@/lib/blog/blog";
import type { BlogChangeRow } from "@/lib/blog/held-changes";
import type { BlogLook } from "@/lib/blog/look";
import { BLOG_PART_WORDS, CATEGORY_PART_WORDS } from "@/lib/blog/words";

export interface HeldRow {
  label: string;
  now: string;
  asked: string;
  /** Whether the release changes it; the rest is drawn as it stands. */
  changed: boolean;
}

export interface HeldBlogView {
  id: string;
  about: string;
  askedBy: { name: string; agent: boolean } | null;
  askedAt: string;
  note: string | null;
  rows: HeldRow[];
  fingerprint: string;
  /** A change of address: only a manager releases it. */
  address: boolean;
}

/** A test requires a word for every key the look has. */
export const LOOK_WORDS: Readonly<Record<string, string>> = {
  language: "Language",
  background: "Background",
  accent: "Colour",
  type: "Type",
  "header.show": "Header",
  "footer.words": "Footer words",
  "footer.privacyUrl": "Privacy notice link",
  "footer.address": "Postal address in the footer",
  image: "Link card picture",
  icon: "Tab icon",
  index: "Search engines may list it",
  feed: "Feed",
};

const none = (v: unknown) => (v === null || v === undefined || v === "" ? "(none)" : String(v));

function lookText(key: string, value: unknown): string {
  if (key === "background") return BACKGROUNDS[value as keyof typeof BACKGROUNDS]?.label ?? none(value);
  if (key === "accent") return ACCENTS[value as keyof typeof ACCENTS]?.label ?? none(value);
  if (key === "type") return value === "serif" ? "A classic font" : "A clean font";
  if (key === "feed") return value === "summary" ? "The standfirst and a link" : "Whole posts";
  if (key === "header.show") return value ? "Shown" : "Hidden";
  if (key === "footer.address" || key === "index") return value ? "Yes" : "No";
  return none(value);
}

export const flatLook = (look: Partial<BlogLook>): Record<string, unknown> => {
  const { header, footer, ...rest } = look;
  return { ...rest, ...(header ? { "header.show": header.show } : {}), ...(footer ? { "footer.words": footer.words, "footer.privacyUrl": footer.privacyUrl, "footer.address": footer.address } : {}) };
};

export async function heldBlogView(dbx: DbOrTx, change: BlogChangeRow): Promise<HeldBlogView> {
  const blog = await ensureBlog(dbx);
  const c = change.change;
  const category = await changeCategory(dbx, c);
  // Every part the release is bound to: what changes first, then the rest as it stands.
  const rows: HeldRow[] = [];
  const push = (label: string, now: string, asked: string) => rows.push({ label, now, asked, changed: now !== asked });
  if ("category" in c) {
    // Walked from the category's own parts, the list its fingerprint reads.
    const cat = (category ?? {}) as Record<string, unknown>;
    const f = (c.fields ?? {}) as Record<string, unknown>;
    const words = (k: string, v: unknown) => (k === "inMenu" ? (v ? "Yes" : "No") : k === "archivedAt" ? (v ? "Yes" : "No") : none(v));
    for (const k of CATEGORY_PARTS) {
      const now = cat[k];
      const asked = k === "archivedAt" ? (c.archive ? "Yes: it leaves the menu and its page" : c.restore ? "No: it comes back, out of the menu, on every live post that names it" : words(k, now)) : words(k, k in f ? f[k] : now);
      push(CATEGORY_PART_WORDS[k] ?? k, words(k, now), asked);
    }
  } else {
    const f = c.fields;
    const formIds = [blog.endFormId, f.endFormId].filter((x): x is string => typeof x === "string" && x !== "");
    const formNames = new Map(formIds.length ? (await dbx.select({ id: forms.id, name: forms.name }).from(forms).where(inArray(forms.id, formIds))).map((r) => [r.id, r.name]) : []);
    const domainIds = [blog.domainId, f.domainId].filter((x): x is string => typeof x === "string" && x !== "");
    const hosts = new Map(domainIds.length ? (await dbx.select({ id: pageDomains.id, host: pageDomains.host }).from(pageDomains).where(inArray(pageDomains.id, domainIds))).map((r) => [r.id, r.host]) : []);
    const own = `${new URL(env().BASE_URL).host}/b/`;
    const where = (id: unknown) => (typeof id === "string" && id ? (hosts.get(id) ?? id) : own);
    const guideIds = [blog.endGuideId, f.endGuideId].filter((x): x is string => typeof x === "string" && x !== "");
    const guideNames = new Map(guideIds.length ? (await dbx.select({ id: guides.id, name: guides.name }).from(guides).where(inArray(guides.id, guideIds))).map((r) => [r.id, r.name]) : []);
    const end = (form: unknown, guide: unknown) => (typeof form === "string" && form ? `The form ${formNames.get(form) ?? form}` : typeof guide === "string" && guide ? `The guide ${guideNames.get(guide) ?? guide}` : "Nothing");
    const has = (k: string) => k in f;
    const value = (k: PublicBlogPart) => (has(k) ? f[k] : (blog as Record<string, unknown>)[k]);
    // Walked from the blog's public parts, the list its fingerprint reads: the end of every post is one row
    // for its form and its guide, and the look one row per key.
    for (const k of PUBLIC_BLOG_PARTS) {
      if (k === "endGuideId") continue;
      if (k === "endFormId") push(BLOG_PART_WORDS.endFormId!, end(blog.endFormId, blog.endGuideId), end(value("endFormId"), value("endGuideId")));
      else if (k === "domainId") push(BLOG_PART_WORDS.domainId!, where(blog.domainId), where(value("domainId")));
      else if (k === "look") {
        // What is given laid over the look as it stands, as the release lays it.
        const given = (f.look ?? {}) as Partial<BlogLook>;
        const now = flatLook(blog.look);
        const asked = flatLook({ ...blog.look, ...given, header: { ...blog.look.header, ...(given.header ?? {}) }, footer: { ...blog.look.footer, ...(given.footer ?? {}) } } as BlogLook);
        for (const key of Object.keys(now)) push(LOOK_WORDS[key] ?? key, lookText(key, now[key]), lookText(key, asked[key]));
      } else push(BLOG_PART_WORDS[k] ?? k, none((blog as Record<string, unknown>)[k]), none(value(k)));
    }
  }
  rows.sort((a, z) => Number(z.changed) - Number(a.changed));
  const [asker] = change.askedBy ? await dbx.select({ name: users.name, kind: users.kind }).from(users).where(eq(users.id, change.askedBy)).limit(1) : [];
  return {
    id: change.id,
    about: category ? `the category ${category.name}` : "the blog's settings",
    askedBy: change.askedBy ? { name: asker?.name ?? "An agent", agent: asker?.kind === "agent" } : null,
    askedAt: change.askedAt.toISOString(),
    note: change.askNote,
    rows,
    fingerprint: await heldChangeFingerprint(dbx, change),
    address: "fields" in c && c.fields !== undefined && "domainId" in c.fields && !("category" in c),
  };
}
