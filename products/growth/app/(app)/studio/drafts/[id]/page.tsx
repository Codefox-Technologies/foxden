import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import { eq } from "drizzle-orm";
import { aiReady } from "@/lib/ai/client";
import { requirePageUser } from "@/lib/auth/require";
import { materialOn } from "@/lib/studio/settings";
import { getDb } from "@/lib/db/client";
import { studioRoutines } from "@/lib/db/schema";
import { translationSource } from "@/lib/studio/translation-source";
import { designContext, personValues } from "@/lib/design/context";
import { renderDocument } from "@/lib/design/render";
import { getDraft, nextStep, usedTarget } from "@/lib/studio/drafts";
import { costWords, DRAFT_STATE_COPY, madeWords, readWords } from "@/lib/studio/words";
import { DraftChoices, DraftPreview, RestoreDraft } from "@/components/studio/DraftView";
import { SourceMark } from "@/components/studio/Desk";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";
import "@/components/studio/studio.css";
import "@/components/studio/press/press.css";
import "@/components/languages/languages.css";
import { adminSighting } from "@/lib/studio/material/screen-presence";
import { createDraftAction, createPostDraftAction, discardDraftAction, restoreDraftAction, useDraftAction } from "../../actions";
import { useTranslationAction } from "./translation-actions";
import { UseTranslation } from "@/components/languages/UseTranslation";
import { languageLabel } from "@/lib/languages/codes";
import { inArray } from "drizzle-orm";
import { socialAccounts } from "@/lib/db/schema";
import { NETWORKS } from "@/lib/social/networks";
import { renderTarget } from "@/lib/social/render";
import { postForRender } from "@/lib/studio/guard";
import { draftPlaces } from "@/lib/studio/drafts";
import { PreviewTabs } from "@/components/social/PreviewTabs";
import { pageContextFor, pageSite } from "@/lib/pages/context";
import { renderPage } from "@/lib/pages/render";
import { createBlogPostDraftAction, createPageDraftAction } from "../../actions";
import { blogSite, postContextFor } from "@/lib/blog/context";
import { renderPost } from "@/lib/blog/render";
import { journeyEmailFacts } from "@/lib/studio/journey-place";
import type { SocialNetworkId } from "@/lib/db/schema/social";
import { PageHead } from "@/components/shell/PageHead";
import { aiByline, PracticeAiNote } from "@/components/ai/PracticeAiNote";

export const metadata: Metadata = { title: "Draft" };
export const dynamic = "force-dynamic";

const KIND_WORDS = { call: "Call", meeting: "Meeting", page: "Page", mention: "What someone wrote" } as const;

/**
 * Only the person it was made for opens it: anyone else, and an id that does not exist, get the same not-found
 * page.
 */
export default async function DraftPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  // Material off on this server: what a draft read before is named, with no way into a material page.
  const reading = materialOn();
  const { id } = await params;
  const db = getDb();
  const draft = await getDraft(db, user, id);
  if (!draft) notFound();
  const [used, design, ready, fast] = await Promise.all([usedTarget(db, draft), designContext(db), aiReady("best"), aiReady("fast")]);
  const look = { ...design, values: personValues(user, design.company.name) };
  const subject = draft.subjects[0]?.subject;
  // A post or a page draft has no email to render.
  const html = draft.document ? renderDocument(draft.document, subject ? { ...look, subject } : look).html : "";
  const place = (await draftPlaces(db, [draft]))[draft.id];
  const postAccounts = draft.post?.accounts.length ? await db.select().from(socialAccounts).where(inArray(socialAccounts.id, draft.post.accounts)) : [];
  const postPreviews = draft.post
    ? postAccounts.map((a) => ({
        accountId: a.id,
        network: a.network as SocialNetworkId,
        networkLabel: NETWORKS[a.network as SocialNetworkId].label,
        handle: a.handle,
        displayName: a.displayName ?? a.handle,
        practice: a.route === "fake",
        whose: (a.ownerId ? "mine" : "company") as "mine" | "company",
        went: false,
        rendition: renderTarget(postForRender({ text: draft.post!.text, versions: draft.post!.versions, link: draft.post!.link }), { network: a.network as SocialNetworkId, handle: a.handle, limits: (a.limits ?? {}) as Record<string, unknown> }).rendition,
      }))
    : [];
  const site = draft.page ? await pageSite(db) : null;
  const pageHtml =
    draft.page && site ? renderPage(draft.page.document, await pageContextFor(db, site, { id: "", name: draft.name, slug: "", isHome: false }, null, draft.page.document), { preview: true, noScript: true }).html : "";
  const pageSettingsOf = draft.page?.document.settings;
  const blog = draft.blogPost ? await blogSite(db) : null;
  const blogCtx = draft.blogPost && blog ? await postContextFor(db, blog, { slug: "", headline: draft.blogPost.document.head.headline }, draft.blogPost.document) : null;
  const blogHtml = draft.blogPost && blog && blogCtx ? renderPost(draft.blogPost.document, blogCtx, { preview: true, noScript: true, endFormId: blog.blog.endFormId, endGuideId: blog.blog.endGuideId }).html : "";
  const blockPage = draft.target.place === "page_block" ? draft.target : null;
  // A translation has one use: its source's translation, by its own button below.
  const translation = draft.target.place === "translation" && draft.translatedFrom && draft.language ? { from: draft.translatedFrom, language: draft.language } : null;
  // The source as it stands now, not as it was when translated.
  const source = translation ? await translationSource(db, translation.from, look) : null;
  const uses = translation
    ? []
    : draft.kind === "blog_post"
      ? [{ as: "blog_post", label: "Make it a blog post" }]
      : draft.kind === "page"
      ? blockPage
        ? []
        : [{ as: "page", label: "Make it a page" }]
      : draft.kind === "post"
      ? draft.target.place === "series_gap"
        ? [
            { as: "series_post", label: "Put it on the calendar" },
            { as: "post", label: "Make it a post without a day" },
          ]
        : [{ as: "post", label: "Make it a post" }]
      : draft.target.place === "journey_email"
        ? [{ as: "journey_email", label: "Put it in the journey" }]
        : undefined;
  // The journey draft's revision, as the person sees it now, rides with Use it.
  const journeyAt = draft.state === "ready" && draft.target.place === "journey_email" ? await journeyEmailFacts(db, draft.target.journey_id, draft.target.step_id) : null;
  const routine = draft.routineId ? (await db.select({ name: studioRoutines.name }).from(studioRoutines).where(eq(studioRoutines.id, draft.routineId)).limit(1))[0]?.name : null;
  const by = madeWords(draft);
  // A practice draft's cost is nothing: it is left unsaid.
  const facts = [readWords(draft.read), draft.usage?.cost_micro_usd ? costWords(draft.usage) : null].filter(Boolean).join(", ");
  const what = routine ? (facts ? `${routine}: ${facts}` : routine) : facts;
  const state = DRAFT_STATE_COPY[draft.state];
  const next = nextStep(draft, used);
  const nextSaid = draft.state === "ready" && next === nextStep({ state: "ready" }, null);

  return (
    <>
      <PageHead composition="record"
        title={draft.name}
        state={<Chip tone={state.tone}>{state.label}</Chip>}
        description={
          <>
            {by}, <LocalTime at={draft.createdAt} format="relative" />.{what ? ` ${what.charAt(0).toUpperCase()}${what.slice(1)}.` : ""}
          </>
        }
        band={draft.how === "ai" ? <PracticeAiNote /> : null}
      />
      <div className="growth-body">
        <div className="growth-draft-page">
          <div className={source ? "growth-draft-page-main growth-translation-pair" : "growth-draft-page-main"}>
            {source ? (
              <section className="growth-draft-email" aria-labelledby="growth-draft-source-title">
                <DraftPreview
                  html={source.html}
                  name={source.name}
                  {...(source.visitor ? { visitor: true } : {})}
                  head={
                    <div>
                      <h2 className="growth-draft-section-title" id="growth-draft-source-title">
                        {`The source, in ${languageLabel(translation!.from.language).replace(/ \(.*\)$/, "")}`}
                      </h2>
                      <p className="growth-draft-email-subject">What it was translated from, as it stands now: read them side by side.</p>
                    </div>
                  }
                />
              </section>
            ) : null}
            {draft.document ? (
            <section className="growth-draft-email" aria-labelledby="growth-draft-email-title">
              <DraftPreview
                html={html}
                name={draft.name}
                head={
                  <div>
                    <h2 className="growth-draft-section-title" id="growth-draft-email-title">
                      The email
                    </h2>
                    <p className="growth-draft-email-subject">As a reader gets it, with your details as the merge fields.</p>
                  </div>
                }
              />
            </section>
            ) : null}
            {draft.page ? (
              <section className="growth-draft-email" aria-labelledby="growth-draft-page-title">
                <DraftPreview
                  html={pageHtml}
                  name={draft.name}
                  visitor
                  address={blockPage || !site ? undefined : `${site.host}/l/${draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`}
                  head={
                    <div>
                      <h2 className="growth-draft-section-title" id="growth-draft-page-title">
                        {blockPage ? `The ${blockPage.block_type === "columns" ? "columns" : blockPage.block_type}` : "The page"}
                      </h2>
                      <p className="growth-draft-email-subject">{place ? `${place}. ` : ""}As a visitor would see it.</p>
                    </div>
                  }
                />
                {!blockPage && pageSettingsOf ? (
                  <div className="growth-draft-search" aria-label="As a search result shows it">
                    <span className="growth-press-from-label">As a search result shows it</span>
                    <span className="growth-draft-search-title">{pageSettingsOf.title || draft.name}</span>
                    <span className="growth-draft-search-line">{pageSettingsOf.description || (fast ? "No description yet: add one in Page settings, or use Suggest there." : "No description yet: add one in Page settings.")}</span>
                  </div>
                ) : null}
                {draft.page.picture_ideas.length ? (
                  <div className="growth-stack-tight">
                    {draft.page.picture_ideas.map((idea) => (
                      <div key={idea.block_id} className="growth-press-idea">
                        <span className="growth-press-idea-words">
                          <span className="growth-press-idea-label">Picture idea</span>
                          <span>{idea.description}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </section>
            ) : null}
            {draft.blogPost ? (
              <section className="growth-draft-email" aria-labelledby="growth-draft-blog-title">
                <DraftPreview
                  html={blogHtml}
                  name={draft.name}
                  visitor
                  address={blogCtx ? blogCtx.address.replace(/^https?:\/\//, "") : undefined}
                  head={
                    <div>
                      <h2 className="growth-draft-section-title" id="growth-draft-blog-title">
                        The blog post
                      </h2>
                      <p className="growth-draft-email-subject">{place ? `${place}. ` : ""}As a reader would see it.</p>
                    </div>
                  }
                />
                <div className="growth-draft-search" aria-label="As a search result shows it">
                  <span className="growth-press-from-label">As a search result shows it</span>
                  <span className="growth-draft-search-title">{draft.blogPost.document.settings.title || draft.blogPost.document.head.headline || draft.name}</span>
                  <span className="growth-draft-search-line">{draft.blogPost.document.settings.description || draft.blogPost.document.head.standfirst || "No description yet: add one in the post's settings."}</span>
                </div>
                {draft.blogPost.picture_ideas.length ? (
                  <div className="growth-stack-tight">
                    {draft.blogPost.picture_ideas.map((idea) => (
                      <div key={idea.block_id} className="growth-press-idea">
                        <span className="growth-press-idea-words">
                          <span className="growth-press-idea-label">{idea.block_id === "cover" ? "Cover picture idea" : "Picture idea"}</span>
                          <span>{idea.description}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </section>
            ) : null}
            {draft.post ? (
              <section className="growth-draft-email" aria-labelledby="growth-draft-post-title">
                <div className="growth-stack">
                  <div>
                    <h2 className="growth-draft-section-title" id="growth-draft-post-title">
                      The post
                    </h2>
                    <p className="growth-draft-email-subject">{place ? `${place}. ` : ""}As each network would show it.</p>
                  </div>
                  {postPreviews.length ? <PreviewTabs previews={postPreviews} pictures={{}} /> : <p className="growth-muted">{draft.post.text}</p>}
                  {draft.post.picture_idea ? (
                    <div className="growth-press-idea">
                      <span className="growth-press-idea-words">
                        <span className="growth-press-idea-label">Picture idea</span>
                        <span>{draft.post.picture_idea.description}</span>
                      </span>
                    </div>
                  ) : null}
                </div>
              </section>
            ) : null}
          </div>
          <div className="growth-draft-page-aside">
            <section className="growth-draft-section" data-use={draft.state === "ready" || undefined} aria-labelledby="growth-draft-use-title">
              <h2 className="growth-draft-section-title" id="growth-draft-use-title">
                {draft.state === "ready" ? "Use it" : draft.state === "used" ? "Used" : "Discarded"}
              </h2>
              {nextSaid ? null : <p className="growth-draft-next">{next}</p>}
              {draft.notes.length ? (
                <ul className="growth-draft-checks">
                  {draft.notes.map((n) => (
                    <li key={n}>
                      <Icon name="info" size={16} aria-hidden="true" />
                      {n}
                    </li>
                  ))}
                </ul>
              ) : null}
              {draft.state === "ready" && blockPage ? (
                <span>
                  <NextLink className={buttonClass({ variant: "primary" })} href={`/pages/${blockPage.page_id}/edit?studio=${draft.id}`}>
                    Open the page
                  </NextLink>
                </span>
              ) : null}
              {draft.state === "ready" && translation ? (
                <UseTranslation language={languageLabel(translation.language).replace(/ \(.*\)$/, "")} what={translation.from.kind === "campaign" ? "email" : translation.from.kind === "blog_post" ? "post" : "page"} use={useTranslationAction.bind(null, draft.id)} />
              ) : null}
              {draft.state === "ready" ? (
                <DraftChoices
                  subjects={translation ? [] : draft.subjects}
                  uses={uses}
                  {...(journeyAt && !("error" in journeyAt) ? { hidden: { revision: String(journeyAt.revision) } } : {})}
                  use={useDraftAction.bind(null, draft.id)}
                  again={ready && draft.how === "ai" && !translation ? (draft.kind === "post" ? createPostDraftAction : draft.kind === "page" ? createPageDraftAction : draft.kind === "blog_post" ? createBlogPostDraftAction : createDraftAction) : null}
                  againOf={draft.id}
                  inbox={adminSighting()?.inbox}
                  discard={discardDraftAction.bind(null, draft.id)}
                  restore={restoreDraftAction.bind(null, draft.id)}
                />
              ) : draft.state === "discarded" ? (
                <div className="growth-stack">
                  <p className="growth-muted">Discarded drafts are kept for 90 days.</p>
                  <span>
                    <RestoreDraft restore={restoreDraftAction.bind(null, draft.id)} />
                  </span>
                </div>
              ) : used ? (
                <span>
                  <NextLink className={buttonClass({ variant: "primary" })} href={used.href}>
                    {`Open the ${used.kind === "journey_email" ? "journey" : used.kind === "blog_post" ? "blog post" : used.kind}`}
                  </NextLink>
                </span>
              ) : null}
            </section>
            {draft.state !== "ready" && draft.subjects.length ? (
              <section className="growth-draft-section" aria-labelledby="growth-draft-subjects-title">
                <h2 className="growth-draft-section-title" id="growth-draft-subjects-title">
                  Subject lines
                </h2>
                <List label="Subject lines">
                  {draft.subjects.map((s, i) => (
                    <ListItem key={i} title={s.subject} sub={s.preview} wrap />
                  ))}
                </List>
              </section>
            ) : null}
            {draft.explanation ? (
              <section className="growth-draft-section" aria-labelledby="growth-draft-why-title">
                <h2 className="growth-draft-section-title" id="growth-draft-why-title">
                  What it made and why
                </h2>
                <p className="growth-draft-why">{draft.explanation}</p>
                <MachineLine compact by={aiByline()} />
              </section>
            ) : null}
            <section className="growth-draft-section" aria-labelledby="growth-draft-read-title">
              <h2 className="growth-draft-section-title" id="growth-draft-read-title">
                What it read
              </h2>
              {draft.read.length ? (
                <List label="What it read" className="growth-draft-reads">
                  {draft.read.map((m) => {
                    const [app] = m.material_id.split(":");
                    // A mention is read on its inbox item (Growth's own); a call, a meeting or a page in the app that keeps it.
                    const own = m.kind === "mention";
                    const lead = app === "cape" || app === "recall" || app === "library" ? <SuiteHead app={app} size={24} /> : <SourceMark kind={m.kind} />;
                    const sub = (
                      <>
                        {KIND_WORDS[m.kind]}, <LocalTime at={m.at} format="date" />
                      </>
                    );
                    return m.url ? (
                      <ListItem key={m.material_id} asChild lead={lead} title={m.title} sub={sub}>
                        {own ? <NextLink href={m.url} /> : <a href={m.url} target="_blank" rel="noopener noreferrer" />}
                      </ListItem>
                    ) : (
                      <ListItem key={m.material_id} lead={lead} title={m.title} sub={sub} />
                    );
                  })}
                </List>
              ) : (
                <p className="growth-muted">{draft.how === "ai" ? (reading ? "Only the brief: no call, meeting or page." : "Only the brief.") : "The customer words it holds."}</p>
              )}
              {draft.brief ? (
                <div className="growth-stack-tight">
                  <span className="growth-desk-from-label">What you asked for</span>
                  <blockquote className="growth-draft-quote">{draft.brief}</blockquote>
                </div>
              ) : null}
              {draft.leftOut.length ? (
                <div className="growth-stack-tight">
                  <span className="growth-desk-from-label">Left out</span>
                  <ul className="growth-notes">
                    {draft.leftOut.map((l, i) => (
                      <li key={i}>{l.title ? `${l.title}: ${l.why}` : l.why}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          </div>
        </div>
      </div>
    </>
  );
}
