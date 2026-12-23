import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { textParam } from "@codefox/shared/list/params.ts";
import { PostEditor } from "@/components/post-editor/PostEditor";
import { requirePageUser } from "@/lib/auth/require";
import { blogSite } from "@/lib/blog/context";
import { postView } from "@/lib/blog/posts";
import { POST_REFUSE } from "@/lib/blog/words";
import { getDb } from "@/lib/db/client";
import { imagePath, listImages } from "@/lib/design/images";
import { listTestimonials, testimonialUse } from "@/lib/feedback/testimonials";
import { liveGuides } from "@/lib/guides/guides";
import { formFacts, formIdsOf, formViews, guideFacts, guideIdsOf, guideViews } from "@/lib/pages/findings";
import type { PageBlock } from "@/lib/pages/document";
import { guideForPageAction, makeGuideForPageAction } from "../../../guides/actions";
import { makeCategoryForPostAction, makeFormForPostAction, publishFromEditorAction, savePostAction } from "../../actions";

export const metadata: Metadata = { title: "Edit post" };
export const dynamic = "force-dynamic";

/** Save keeps the draft; the live post never changes on a save. */
export default async function EditPost({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const db = getDb();
  const view = await postView(db, id);
  if (!view) notFound();
  if (view.state === "archived") redirect("/blog?show=archived");
  const { post } = view;
  const named = formIdsOf({ blocks: post.draft.blocks as PageBlock[] });
  const [s, images, live, facts, agreed] = await Promise.all([blogSite(db), listImages(db), formViews(db), formFacts(db), listTestimonials(db, { filter: "agreed", limit: 200 })]);
  // Only agreed testimonials that may be quoted now.
  const quotes = agreed.rows.flatMap((t) => {
    const use = testimonialUse(t);
    return use.ok ? [{ id: t.id, words: use.words, by: use.attribution }] : [];
  });
  // Every live form for the picker, and any form a block names that is no longer live (so the block says so).
  const missing = named.filter((f) => !facts.some((x) => x.id === f));
  const [extraViews, extraFacts] = missing.length ? await Promise.all([formViews(db, missing), formFacts(db, missing)]) : [[], []];
  // Every guide not archived for the picker, and any archived guide a block names (so the block says so).
  const guideIds = [...new Set([...(await liveGuides(db)).map((g) => g.id), ...guideIdsOf({ blocks: post.draft.blocks as PageBlock[] })])];
  const [guides, namedGuides] = await Promise.all([guideViews(db, guideIds), guideFacts(db, guideIds)]);
  const locked = view.live ? POST_REFUSE.live : view.scheduled ? POST_REFUSE.scheduled : null;
  return (
    <PostEditor
      postId={post.id}
      initial={{ document: post.draft, slug: post.slug, base: post.draftUpdatedAt.toISOString() }}
      look={{
        company: s.site.company,
        companyAccent: s.site.companyAccent,
        baseUrl: s.site.baseUrl,
        pampasOrigin: s.site.pampasOrigin,
        confirmationCanGo: s.site.confirmationCanGo,
        blog: { name: s.blog.name, look: s.blog.look, address: s.view.address, endFormId: s.blog.endFormId, endGuideId: s.blog.endGuideId },
        prefix: s.prefix,
        host: s.host,
      }}
      categories={s.categories}
      forms={[...live, ...extraViews]}
      formFacts={[...facts, ...extraFacts]}
      guides={guideIds.flatMap((g) => (guides[g] ? [guides[g]] : []))}
      guideFacts={namedGuides}
      makeGuide={makeGuideForPageAction}
      readGuide={guideForPageAction}
      images={images.map((i) => ({ id: i.id, src: imagePath(i.name), name: i.originalName, width: i.width, height: i.height }))}
      quotes={quotes}
      me={user.kind === "person" ? (user.name ?? "") : ""}
      state={view.state}
      takenDownAt={view.takenDownAt?.toISOString() ?? null}
      liveAddress={view.live ? view.address : null}
      addressLocked={locked}
      openSettings={textParam((await searchParams).settings) === "1"}
      save={savePostAction.bind(null, post.id)}
      publish={publishFromEditorAction.bind(null, post.id)}
      makeForm={makeFormForPostAction}
      makeCategory={makeCategoryForPostAction}
    />
  );
}
