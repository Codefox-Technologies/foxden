import type { Metadata } from "next";
import { and, asc, eq, isNull, ne, notExists, or } from "drizzle-orm";
import { BlogSettingsForms } from "@/components/blog/BlogSettingsForms";
import { CategoryList, NewCategory } from "@/components/blog/CategoryList";
import { HeldBlogChange } from "@/components/blog/HeldBlogChange";
import { heldBlogView } from "@/components/blog/held-rows";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SectionHead } from "@/packages/brand/react/Frame";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { blogView, ensureBlog } from "@/lib/blog/blog";
import { listCategories, type CategoryView } from "@/lib/blog/categories";
import { CATEGORIES_EMPTY } from "@/lib/blog/words";
import { openBlogChange } from "@/lib/blog/held-changes";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { forms, guides, pageDomains, pages } from "@/lib/db/schema";
import { ACCENTS, BACKGROUNDS } from "@/lib/design/palette";
import { archiveCategoryAction, createCategoryAction, moveCategoriesAction, restoreCategoryAction, setCategoryMenuAction, updateCategoryAction, releaseBlogChangeAction, saveBlogAction, sendBackBlogChangeAction } from "../actions";

export const metadata: Metadata = { title: "Blog settings" };
export const dynamic = "force-dynamic";

const card = (c: CategoryView) => ({ id: c.id, name: c.name, slug: c.slug, description: c.description, inMenu: c.inMenu, livePosts: c.livePosts });

/** Anyone who can use Growth changes these, at once; the address is a manager's. */
export default async function BlogSettingsPage() {
  const user = await requirePageUser();
  const db = getDb();
  const view = await blogView(db, await ensureBlog(db, user));
  const b = view.blog;
  const held = await openBlogChange(db);
  const heldView = held ? await heldBlogView(db, held) : null;
  // The company's own addresses, serving the blog already or nothing yet (never an address for short links).
  const domains = await db
    .select({ id: pageDomains.id, host: pageDomains.host, state: pageDomains.state })
    .from(pageDomains)
    .where(and(isNull(pageDomains.removedAt), ne(pageDomains.serves, "links"), or(eq(pageDomains.serves, "blog"), notExists(db.select({ id: pages.id }).from(pages).where(and(eq(pages.domainId, pageDomains.id), isNull(pages.archivedAt)))))))
    .orderBy(asc(pageDomains.host));
  const liveForms = await db.select({ id: forms.id, name: forms.name }).from(forms).where(and(isNull(forms.archivedAt), eq(forms.kind, "growth"))).orderBy(asc(forms.name));
  const endGuides = await db.select({ id: guides.id, name: guides.name }).from(guides).where(isNull(guides.archivedAt)).orderBy(asc(guides.name));
  const [categories, archivedCategories] = await Promise.all([listCategories(db), listCategories(db, { archived: true })]);
  const noCategories = categories.length === 0 && archivedCategories.length === 0;
  const decide = user.kind !== "agent" && (!heldView?.address || canManage(user));
  return (
    <>
      <PageHead title="Blog settings" description={`How the blog at ${view.address.replace(/^https?:\/\//, "")} looks: its categories, what ends every post, its feed and its search listing.`} />
      <PageBody>
        {held && heldView ? (
          <HeldBlogChange change={heldView} decide={decide} release={releaseBlogChangeAction.bind(null, held.id, heldView.fingerprint)} sendBack={sendBackBlogChangeAction.bind(null, held.id)} />
        ) : null}
        <section className="growth-stack" id="categories" aria-labelledby="growth-blog-categories">
          <SectionHead id="growth-blog-categories" title="Categories" aside="Groups of posts, each with a page of its own, in the order the blog's menu shows them." actions={noCategories ? null : <NewCategory create={createCategoryAction} primary={false} />} />
          {noCategories ? (
            <EmptyState bare headingLevel={3} title={CATEGORIES_EMPTY.title} hint={CATEGORIES_EMPTY.hint} action={<NewCategory create={createCategoryAction} label={CATEGORIES_EMPTY.action} primary={false} />} />
          ) : (
            <CategoryList
              categories={categories.map(card)}
              archived={archivedCategories.map(card)}
              actions={{ create: createCategoryAction, update: updateCategoryAction, menu: setCategoryMenuAction, move: moveCategoriesAction, archive: archiveCategoryAction, restore: restoreCategoryAction }}
            />
          )}
        </section>
        <BlogSettingsForms
          save={saveBlogAction}
          blog={{
            name: b.name,
            description: b.description,
            look: b.look,
            endFormId: b.endFormId,
            endGuideId: b.endGuideId,
            own: `${new URL(env().BASE_URL).host}/b/`,
            domainId: b.domainId,
            domains,
            where: view.address,
            canChoose: canManage(user) && user.kind !== "agent",
            forms: liveForms,
            guides: endGuides,
            backgrounds: Object.entries(BACKGROUNDS).map(([id, v]) => ({ id, label: v.label })),
            accents: Object.entries(ACCENTS).map(([id, v]) => ({ id, label: v.label })),
            feed: view.feed,
            sitemap: view.sitemap,
          }}
        />
      </PageBody>
    </>
  );
}
