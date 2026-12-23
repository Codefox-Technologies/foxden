import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { images } from "@/lib/db/schema";
import { OWN_IMAGE } from "@/lib/design/document";
import { imagePath } from "@/lib/design/images";
import { pageSite, type PageSite } from "@/lib/pages/context";
import { formIdsOf, formViews, guideIdsOf, guideViews } from "@/lib/pages/findings";
import type { PageBlock } from "@/lib/pages/document";
import { blogView, ensureBlog, type BlogRow, type BlogView } from "./blog";
import { listCategories } from "./categories";
import type { PostDocument } from "./document";
import type { BlogCategoryView, PostContext } from "./render";

export interface BlogSite {
  site: PageSite;
  blog: BlogRow;
  view: BlogView;
  /** The archived ones marked. */
  categories: BlogCategoryView[];
  /** As a reader types it, before a post's slug: "blog.larkmoor-supply.com/" or "growth.example/b/". */
  prefix: string;
  host: string;
}

export async function blogSite(db: Db): Promise<BlogSite> {
  return blogSiteFor(db, await ensureBlog(db));
}

/** The serving route never makes the blog: a visitor before anyone opened it finds none. */
export async function blogSiteFor(db: Db, blog: BlogRow): Promise<BlogSite> {
  const [site, view, live, archived] = await Promise.all([pageSite(db), blogView(db, blog), listCategories(db), listCategories(db, { archived: true })]);
  const categories: BlogCategoryView[] = [
    ...live.map((c) => ({ id: c.id, name: c.name, slug: c.slug, inMenu: c.inMenu, onLivePost: c.livePosts > 0 })),
    ...archived.map((c) => ({ id: c.id, name: c.name, slug: c.slug, inMenu: false, archived: true, onLivePost: c.livePosts > 0 })),
  ];
  const prefix = view.address.replace(/^https?:\/\//, "");
  return { site, blog, view, categories, prefix, host: view.domain?.host ?? site.host };
}

export const postFormIds = (doc: Pick<PostDocument, "blocks">, endFormId: string | null): string[] => [...new Set([...formIdsOf({ blocks: doc.blocks as PageBlock[] }), ...(endFormId ? [endFormId] : [])])];

export const postGuideIds = (doc: Pick<PostDocument, "blocks">, blog: Pick<BlogRow, "endFormId" | "endGuideId">): string[] => [
  ...new Set([...guideIdsOf({ blocks: doc.blocks as PageBlock[] }), ...(!blog.endFormId && blog.endGuideId ? [blog.endGuideId] : [])]),
];

async function postImageSizes(db: Db, doc: PostDocument): Promise<Record<string, { width: number; height: number }>> {
  const srcs = [doc.head.cover.src, doc.head.byline.picture, ...doc.blocks.flatMap((b) => (b.type === "image" ? [b.src] : []))].filter((src) => OWN_IMAGE.test(src));
  if (!srcs.length) return {};
  const names = [...new Set(srcs)].map((src) => src.slice("/api/public/images/".length));
  const rows = await db.select({ name: images.name, width: images.width, height: images.height }).from(images).where(inArray(images.name, names));
  return Object.fromEntries(rows.map((r) => [imagePath(r.name), { width: r.width, height: r.height }]));
}

export async function postContextFor(db: Db, s: BlogSite, post: { slug: string; headline: string }, doc: PostDocument, dates?: PostContext["dates"]): Promise<PostContext> {
  const [forms, guides, sizes] = await Promise.all([formViews(db, postFormIds(doc, s.blog.endFormId)), guideViews(db, postGuideIds(doc, s.blog)), postImageSizes(db, doc)]);
  return {
    name: post.headline || "Untitled post",
    company: s.site.company,
    companyAccent: s.site.companyAccent,
    baseUrl: s.site.baseUrl,
    address: `${s.view.address}${post.slug}`,
    pageId: "",
    forms: Object.fromEntries(forms.map((f) => [f.id, f])),
    guides,
    pampasOrigin: s.site.pampasOrigin,
    practicePampas: s.site.practicePampas ?? null,
    images: sizes,
    blog: { name: s.blog.name, description: s.blog.description, look: s.blog.look, address: s.view.address, categories: s.categories },
    ...(dates ? { dates } : {}),
  };
}
