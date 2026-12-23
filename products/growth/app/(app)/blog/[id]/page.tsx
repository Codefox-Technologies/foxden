import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { textParam } from "@codefox/shared/list/params.ts";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { CopyField } from "@/packages/brand/react/copy";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { LinkPreview } from "@/packages/brand/react/LinkPreview";
import { Banner } from "@/packages/brand/react/Notice";
import { SearchPreview } from "@/packages/brand/react/SearchPreview";
import { StateMark } from "@/components/moments/StateMark";
import { waitingWords } from "@/lib/outward/words";
import { lookOf, RecordLook } from "@/components/pages/RecordLook";
import { VersionList } from "@/components/pages/VersionList";
import { PostAskCard, PostVersionActions, PublishPost, ScheduledCard, UnpublishPost, UnschedulePost, type PostAskView } from "@/components/blog/PostDecisions";
import { PostResults } from "@/components/blog/PostResults";
import { PostRowActions } from "@/components/blog/PostRowActions";
import { ShareCard } from "@/components/blog/SharePost";
import { postStateMark } from "@/components/blog/states";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { countryFileState } from "@/lib/analytics/geo-update";
import { postChanges } from "@/lib/blog/changes";
import { blogSite, postContextFor } from "@/lib/blog/context";
import { checkPostNow } from "@/lib/blog/facts";
import { postFingerprint, samePost } from "@/lib/blog/fingerprint";
import { listPostVersions, postView } from "@/lib/blog/posts";
import { postGroup } from "@/lib/blog/translations";
import { TranslationsSection } from "@/components/pages/TranslationsSection";
import { SideSection } from "@/components/pages/SideSection";
import { listAccounts } from "@/lib/social/accounts";
import { aiReady } from "@/lib/ai/client";
import { languageLabel } from "@/lib/languages/codes";
import { languagesNow } from "@/lib/languages/now";
import { olderThanBaseOf, TRANSLATION_RULE } from "@/lib/languages/words";
import { translatePostAction } from "../translation-actions";
import { postBlocker } from "@/lib/blog/publish";
import { renderPost } from "@/lib/blog/render";
import { postResults } from "@/lib/blog/results";
import { socialPostsLinking } from "@/lib/blog/share";
import { UNTITLED_POST } from "@/lib/blog/words";
import { getDb } from "@/lib/db/client";
import { getDraft } from "@/lib/studio/drafts";
import { users } from "@/lib/db/schema";
import { resultDays } from "@/lib/pages/results";
import { archivePostAction, duplicatePostAction, movePostAction, publishAskedPostAction, publishPostAction, restorePostAction, restorePostVersionAction, scheduleDraftAction, sendBackPostAction, sharePostAction, unpublishPostAction, unschedulePostAction } from "../actions";
import "@/components/pages/pages.css";
import "@/components/blog/blog.css";

export const metadata: Metadata = { title: "Blog post" };
export const dynamic = "force-dynamic";

const ANSWER = {
  published: { label: "Published as asked", tone: "success" },
  scheduled: { label: "Scheduled as asked", tone: "success" },
  sent_back: { label: "Sent back", tone: "warning" },
  closed: { label: "Closed", tone: "quiet" },
} as const;

export default async function PostRecord({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const query = await searchParams;
  const days = resultDays(textParam(query.days));
  const look = lookOf(textParam(query.look));
  const device = textParam(query.device) === "phone" ? "phone" : "desktop";
  const db = getDb();
  const view = await postView(db, id);
  if (!view) notFound();
  const s = await blogSite(db);
  const { post } = view;
  const versions = await listPostVersions(db, id);
  const results = post.firstPublishedAt ? await postResults(db, id, days) : null;
  const name = post.headline || UNTITLED_POST;
  const archived = view.state === "archived";
  const mark = postStateMark(view.state, user.kind !== "agent", view.takenDownAt);
  const dates = post.firstPublishedAt ? { first: post.firstPublishedAt, updated: post.publishedAt } : undefined;
  // What a reader sees now (the live version, else the draft as it would read once live), the draft, or a kept
  // version.
  const kept = typeof look === "number" ? versions.find((v) => v.number === look) : look === "now" ? versions.find((v) => v.live) : undefined;
  if (look === null || (typeof look === "number" && !kept)) notFound();
  const shownDoc = kept?.document ?? (look === "now" ? view.live?.document : undefined) ?? post.draft;
  const html = renderPost(shownDoc, await postContextFor(db, s, { slug: kept?.slug ?? post.slug, headline: shownDoc.head.headline }, shownDoc, dates), { preview: true, noScript: true, endFormId: s.blog.endFormId, endGuideId: s.blog.endGuideId }).html;
  const [languages, group, studio] = await Promise.all([languagesNow(db), postGroup(db, post), aiReady("fast")]);
  const inGroup = new Set(group.map((g) => g.language).concat(post.language));
  const translations =
    languages.on.length > 1 || group.length
      ? {
          rows: group.map((g) => ({ id: g.id, href: `/blog/${g.id}`, label: languageLabel(g.language), address: g.live ? `${s.view.address}${g.slug}` : null, live: g.live, base: g.isBase, current: g.id === id, stale: g.stale })),
          options: !archived && !post.translationOf ? languages.on.filter((c) => !inGroup.has(c)).map((code) => ({ code, label: languageLabel(code) })) : [],
        }
      : null;
  // A finding, never a stop.
  const older = olderThanBaseOf(group, id, "post");
  const draftChecked = await checkPostNow(db, post.draft);
  const fixes = draftChecked.problems.filter((p) => p.level === "fix").map((p) => p.sentence);
  const changes = postChanges(view.live?.document ?? null, post.draft);
  const publishable = !archived && (!view.live || view.changedSinceLive);
  const now = Date.now();

  const asked = view.ask ? versions.find((v) => v.id === view.ask!.versionId) : undefined;
  const askView: PostAskView | null = asked
    ? {
        postId: id,
        versionId: asked.id,
        number: asked.number,
        askedBy: asked.asked?.by ? { name: asked.asked.by.name, agent: asked.asked.by.agent } : null,
        askedAt: asked.asked!.at.toISOString(),
        askedFor: asked.asked?.for?.toISOString() ?? null,
        forPassed: Boolean(asked.asked?.for && asked.asked.for.getTime() <= now),
        note: asked.asked?.note ?? null,
        draftMoved: !samePost(asked.document, post.draft),
        blocked: await postBlocker(db, asked.document),
        html: renderPost(asked.document, await postContextFor(db, s, { slug: asked.slug, headline: asked.document.head.headline }, asked.document, dates), { preview: true, noScript: true, endFormId: s.blog.endFormId, endGuideId: s.blog.endGuideId }).html,
        address: view.address,
      }
    : null;

  const scheduledVersion = view.scheduled ? versions.find((v) => v.id === view.scheduled!.id) : undefined;
  const scheduledBy = view.scheduled?.by ? ((await db.select({ name: users.name }).from(users).where(eq(users.id, view.scheduled.by)).limit(1))[0]?.name ?? null) : null;
  const scheduleMoved = scheduledVersion ? !samePost(scheduledVersion.document, post.draft) : false;

  const settings = post.draft.settings;
  const title = settings.title || post.draft.head.headline || name;
  const description = settings.description || post.draft.head.standfirst;
  const card = settings.image || post.draft.head.cover.src;
  const pictureUrl = card ? `${s.site.baseUrl.replace(/\/+$/, "")}${card}` : null;
  const fingerprint = postFingerprint(post);
  const calendar = view.scheduled ? { at: view.scheduled.at.toISOString(), scheduled: true } : view.live && post.firstPublishedAt ? { at: post.firstPublishedAt.toISOString(), scheduled: false } : null;
  const drafted = calendar ? await socialPostsLinking(db, view.address) : [];
  const networks = calendar ? [...new Set((await listAccounts(db, user)).filter((a) => a.state === "connected" || a.state === "expiring").map((a) => a.network))] : [];
  // Only the person the draft was made for sees it; the studio's own read answers nobody else.
  const studioDraft = post.madeFrom?.kind === "studio" ? await getDraft(db, user, post.madeFrom.draft_id) : null;

  const line = view.live
    ? view.changedSinceLive
      ? "Anyone can read it at its address. The draft has changes that are not live yet."
      : "Anyone can read it at its address."
    : view.scheduled
      ? `${scheduledBy ? `Scheduled by ${scheduledBy}. ` : ""}Its checks run again at its time, and a fix found then stops it.`
      : archived
        ? "It is off the blog. Bring it back as a draft from the menu."
        : view.ask
          ? "Not live yet: a tool asked to publish it, and it waits for a person."
          : view.takenDownAt
            ? "Nobody can read it until it is published again."
            : "Not published yet: nobody can read it. Publish or schedule it when it is ready.";

  return (
    <>
      <PageHead
        composition="record"
        back={{ href: archived ? "/blog?show=archived" : "/blog", label: "Blog" }}
        title={name}
        state={<StateMark state={mark.state} label={mark.label} since={mark.since} />}
        description={line}
        actions={
          <div className="growth-actions">
            {archived ? null : (
              <NextLink className={buttonClass({ variant: "secondary" })} href={`/blog/${id}/edit`}>
                <Icon name="pen-line" />
                Edit
              </NextLink>
            )}
            {/* Take off the schedule sits in the schedule's own band; here only when that band has no version to show. */}
            {view.scheduled && !scheduledVersion && !archived ? <UnschedulePost name={name} unschedule={unschedulePostAction.bind(null, id)} /> : null}
            {view.live && !archived ? <UnpublishPost name={name} unpublish={unpublishPostAction.bind(null, id)} /> : null}
            {/* Drawn while the post is not archived, so its success state outlives the post going live. */}
            {archived ? null : <PublishPost address={view.address} changes={changes} fixes={fixes} fingerprint={fingerprint} live={Boolean(view.live)} primary={!askView} publish={publishPostAction.bind(null, id)} share={sharePostAction.bind(null, id)} editHref={`/blog/${id}/edit`} canPublish={publishable} older={older} />}
            <PostRowActions id={id} name={name} live={Boolean(view.live)} archived={archived} actions={{ duplicate: duplicatePostAction, archive: archivePostAction, restore: restorePostAction }} />
          </div>
        }
      >
        {view.live ? (
          <div className="growth-head-address">
            <CopyField value={view.address} label="The post's address" action="Copy" buttonClassName={buttonClass({ variant: "secondary" })} />
          </div>
        ) : null}
        {studioDraft ? (
          <p className="growth-blog-made">
            <Icon name="notebook-pen" />
            <span>Drafted in the studio</span>
            <Link asChild>
              <NextLink href={`/studio/drafts/${studioDraft.id}`}>Open the draft</NextLink>
            </Link>
          </p>
        ) : null}
      </PageHead>
      <PageBody className="growth-page-record">
        {archived ? (
          <Banner tone="info" title="This post is archived">
            It is off the blog and kept as it was. Bring it back from the menu: it comes back as a draft.
          </Banner>
        ) : null}
        {askView ? <PostAskCard ask={askView} decide={user.kind !== "agent"} publish={publishAskedPostAction.bind(null, askView.versionId)} sendBack={sendBackPostAction.bind(null, askView.versionId)} older={older} /> : null}
        {view.scheduled && scheduledVersion ? (
          <ScheduledCard
            at={view.scheduled.at.toISOString()}
            by={scheduledBy}
            number={view.scheduled.number}
            draftMoved={scheduleMoved}
            archived={archived}
            move={movePostAction.bind(null, id, `${view.scheduled.id}@${view.scheduled.at.toISOString()}`)}
            scheduleDraft={scheduleMoved && fixes.length === 0 ? scheduleDraftAction.bind(null, id, fingerprint, view.scheduled.at.toISOString()) : null}
            unschedule={<UnschedulePost name={name} unschedule={unschedulePostAction.bind(null, id)} />}
          />
        ) : null}
        <div className="growth-page-record-grid">
          <RecordLook
            base={`/blog/${id}`}
            look={look}
            live={view.live?.number ?? null}
            draftDiffers={view.changedSinceLive}
            device={device}
            html={html}
            address={view.address}
            name={name}
            reader="reader"
            poster={shownDoc.head.cover.src || null}
          />
          <div className="growth-page-record-side growth-side">
            {calendar && !archived ? <ShareCard share={sharePostAction.bind(null, id)} primary={!publishable && !askView} live={Boolean(view.live)} calendar={calendar} drafted={drafted} networks={networks} /> : null}
            {results ? (
              <SideSection title="Results" aside="How often the post was read, and who signed up through it.">
                <PostResults live={Boolean(view.live)} results={results} href={(n) => (n === 30 ? `/blog/${id}` : `/blog/${id}?days=${n}`)} countryFile={await countryFileState(db)} manager={canManage(user) && user.kind !== "agent"} />
              </SideSection>
            ) : null}
            {translations ? (
              <TranslationsSection
                what="this post"
                rows={translations.rows}
                options={translations.options}
                studio={studio}
                run={post.translationOf ? null : translatePostAction.bind(null, id)}
                rule={post.translationOf ? `A translation into ${languageLabel(post.language)}: its own post, published on its own.` : TRANSLATION_RULE}
              />
            ) : null}
            {versions.length ? (
              <SideSection title="Versions" aside="Kept each time the post went live, was scheduled, or a tool asked to publish it.">
                <VersionList
                  rows={versions.map((v) => ({
                    key: v.id,
                    number: v.number,
                    marks: (
                      <>
                        {v.live ? <StateMark state="published" label="Live" /> : null}
                        {v.scheduledFor ? <StateMark state="scheduled" label="Scheduled" /> : null}
                        {v.asked ? v.answer ? <Chip size="sm" tone={ANSWER[v.answer.kind].tone}>{ANSWER[v.answer.kind].label}</Chip> : <StateMark state="waiting" label={waitingWords(user.kind !== "agent")} /> : null}
                      </>
                    ),
                    when: v.publishedAt ? { words: "Went live", at: v.publishedAt } : v.scheduledFor ? { words: "Goes live", at: v.scheduledFor } : v.asked ? { words: "Asked", at: v.asked.at } : { words: "Kept", at: v.madeAt },
                    asksFor: !v.publishedAt && !v.scheduledFor && v.asked && !v.answer ? v.asked.for : null,
                    by: v.madeBy,
                    note: v.answer?.note,
                    actions: <PostVersionActions postId={id} number={v.number} archived={archived} restore={restorePostVersionAction.bind(null, id, v.number)} />,
                  }))}
                />
              </SideSection>
            ) : null}
            <SideSection title="Where its link is shared" aside="How the post shows on social networks and in messages.">
              <LinkPreview title={title} description={description} image={pictureUrl} host={s.host} />
            </SideSection>
            <SideSection title="In search results" actions={archived ? undefined : (
              <Link asChild>
                <NextLink href={`/blog/${id}/edit?settings=1`}>Change them in Post settings</NextLink>
              </Link>
            )}>
              <SearchPreview siteName={s.blog.name} url={view.address} title={title} description={description} />
              {post.draft.settings.index && s.blog.look.index ? null : <p className="growth-muted growth-side-line">Search engines are asked not to list it{s.blog.look.index ? "" : ": the blog says so on Blog settings"}.</p>}
            </SideSection>
          </div>
        </div>
      </PageBody>
    </>
  );
}
