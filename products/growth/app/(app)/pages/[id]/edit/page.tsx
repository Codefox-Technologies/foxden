import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { textParam } from "@codefox/shared/list/params.ts";
import { PageEditor } from "@/components/page-editor/PageEditor";
import { variantLocks } from "@/components/page-editor/page-state";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { imagePath, listImages } from "@/lib/design/images";
import { pageSite } from "@/lib/pages/context";
import { formFacts, formIdsOf, formViews, guideFacts, guideIdsOf, guideViews } from "@/lib/pages/findings";
import { liveGuides } from "@/lib/guides/guides";
import { listPageDomains } from "@/lib/pages/domains";
import { listVersions, pageView } from "@/lib/pages/pages";
import { pageResults } from "@/lib/pages/results";
import { PAGE_REFUSE } from "@/lib/pages/words";
import { listTestimonials, testimonialsById, testimonialUse } from "@/lib/feedback/testimonials";
import { WALL_GAP } from "@/lib/pages/words";
import { makeFormForPageAction, savePageAction } from "../../actions";
import { builderStudio, editorDepth } from "../../studio";
import { addVariantAction, removeVariantAction, saveVariantAction } from "../../test-actions";
import { latestPageTest } from "@/lib/pages/tests";
import { bookingPeople } from "@/lib/booking/people";
import { VariantBar } from "@/components/pages/VariantBar";
import { guideForPageAction, makeGuideForPageAction } from "../../../guides/actions";

export const metadata: Metadata = { title: "Edit page" };
export const dynamic = "force-dynamic";

/** Save keeps the draft; the live page never changes here. */
export default async function EditPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const db = getDb();
  const view = await pageView(db, id);
  if (!view) notFound();
  if (view.state === "archived") redirect(`/pages/${id}`);
  const { page } = view;
  const named = formIdsOf(page.draft);
  const [site, images, live, facts, domains, agreed, versions] = await Promise.all([pageSite(db), listImages(db), formViews(db), formFacts(db), listPageDomains(db), listTestimonials(db, { filter: "agreed", limit: 200 }), listVersions(db, id)]);
  const results = view.live || versions.some((v) => v.publishedAt) ? await pageResults(db, id, 30) : null;
  // Only agreed testimonials that may be quoted now, featured first, then newest.
  const quotes = agreed.rows
    .flatMap((t) => {
      const use = testimonialUse(t);
      return use.ok ? [{ id: t.id, words: use.words, by: use.attribution, name: t.shownAs, detail: t.nameAs === "none" ? "" : t.authorDetail, featured: t.featured }] : [];
    })
    .sort((a, b) => Number(b.featured) - Number(a.featured));
  // A testimonial a wall names that can no longer be shown: the editor says why, in its place.
  const walled = [...new Set(page.draft.blocks.flatMap((b) => (b.type === "testimonials" ? b.testimonialIds : [])))].filter((tid) => !quotes.some((q) => q.id === tid));
  const lost = await testimonialsById(db, walled);
  const wallGaps = Object.fromEntries(walled.map((tid) => {
    const t = lost.get(tid) ?? null;
    const use = testimonialUse(t);
    return [tid, WALL_GAP(t ? t.shownAs || t.authorName : "", use.ok ? "gone" : use.why)];
  }));
  // Every live form for the picker, and any form a block names that is no longer live (so the block says so).
  const missing = named.filter((f) => !facts.some((x) => x.id === f));
  const query = await searchParams;
  const studio = await builderStudio(db, user, id, textParam(query.studio));
  const [extraViews, extraFacts] = missing.length ? await Promise.all([formViews(db, missing), formFacts(db, missing)]) : [[], []];
  // Every guide not archived for the picker, and any archived guide a block names (so the block says so).
  const guideIds = [...new Set([...(await liveGuides(db)).map((g) => g.id), ...guideIdsOf(page.draft)])];
  const [guides, namedGuides] = await Promise.all([guideViews(db, guideIds), guideFacts(db, guideIds)]);
  const depth = await editorDepth(db, page, view.domain?.host ?? site.host);
  // A tab other than A opens that variant's own draft, saved as the variant's.
  const test = await latestPageTest(db, page.id);
  const open = test && test.test.state !== "ended" ? test : null;
  const asked = textParam(query.variant)?.toUpperCase() ?? "A";
  const variant = open && open.test.state === "draft" && asked !== "A" ? open.variants.find((v) => v.letter === asked) : undefined;
  const locks = variantLocks(variant?.letter ?? null);
  const letters = open ? open.variants.map((v) => v.letter) : [];
  const next = ["B", "C", "D"].find((l) => !letters.includes(l as never));
  const variantBar = open ? (
    <VariantBar
      pageId={page.id}
      letters={letters}
      current={variant?.letter ?? "A"}
      running={open.test.state !== "draft"}
      add={next ? addVariantAction.bind(null, open.test.id, next) : null}
      remove={variant && variant.letter === letters.at(-1) && letters.length > 2 ? removeVariantAction.bind(null, open.test.id, variant.letter) : null}
    />
  ) : undefined;
  return (
    <PageEditor
      pageId={page.id}
      key={variant?.letter ?? "A"}
      initial={{ document: variant ? variant.document : page.draft, name: page.name, slug: page.slug, domainId: page.domainId, isHome: page.isHome, base: (variant ? variant.updatedAt : page.draftUpdatedAt).toISOString() }}
      variantBar={variantBar}
      look={{ ...site, bookingPeople: await bookingPeople(db) }}
      domains={domains.map((d) => ({ id: d.id, host: d.host }))}
      forms={[...live, ...extraViews]}
      formFacts={[...facts, ...extraFacts]}
      images={images.map((i) => ({ id: i.id, src: imagePath(i.name), name: i.originalName, width: i.width, height: i.height }))}
      addressLocked={locks.address ?? (view.live ? PAGE_REFUSE.live : null)}
      nameLocked={locks.name}
      openSettings={textParam(query.settings) === "1"}
      state={view.state}
      takenDownAt={view.takenDownAt?.toISOString() ?? null}
      liveAddress={view.live ? view.address : null}
      figures={results ? { views: results.views, signups: results.signups, per100: results.per100 } : null}
      recordHref={`/pages/${page.id}`}
      save={variant ? saveVariantAction.bind(null, open!.test.id, variant.letter) : savePageAction.bind(null, page.id)}
      makeForm={makeFormForPageAction}
      guides={guideIds.flatMap((g) => (guides[g] ? [guides[g]] : []))}
      guideFacts={namedGuides}
      makeGuide={makeGuideForPageAction}
      readGuide={guideForPageAction}
      quotes={quotes}
      wallGaps={wallGaps}
      depth={depth}
      {...studio}
    />
  );
}
