import type { Metadata } from "next";
import NextLink from "next/link";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime, type LocalTimeFormat } from "@/packages/brand/react/LocalTime";
import { Pagination } from "@/packages/brand/react/Navigation";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { StateMark } from "@/components/moments/StateMark";
import { WaitingForYou } from "@/components/outward/WaitingForYou";
import { PostRowActions } from "@/components/blog/PostRowActions";
import { postStateMark } from "@/components/blog/states";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { count, figure } from "@/lib/audience/words";
import { requirePageUser } from "@/lib/auth/require";
import { blogView, ensureBlog } from "@/lib/blog/blog";
import { countBlogPosts, listBlogPosts, type PostListState, type PostView } from "@/lib/blog/posts";
import { failingSchedules } from "@/lib/blog/publish";
import { blogFigures, recentPostViews } from "@/lib/blog/results";
import { Alert } from "@/packages/brand/react/Notice";
import { BLOG_EMPTY, UNTITLED_POST } from "@/lib/blog/words";
import { getDb } from "@/lib/db/client";
import { languageLabel } from "@/lib/languages/codes";
import { waitingLooks } from "@/lib/home/brief";
import { waitingForPeople } from "@/lib/outward/registry";
import { archivePostAction, createPostAction, duplicatePostAction, restorePostAction, startFromStudioDraftAction } from "./actions";
import { createBlogPostInPlanAction } from "@/app/(app)/plans/in-plan-actions";
import { listDrafts } from "@/lib/studio/drafts";
import { NewPost } from "./NewPost";
import "@/components/blog/blog.css";

export const metadata: Metadata = { title: "Blog" };
export const dynamic = "force-dynamic";

const SHOW: Record<string, PostListState> = { live: "live", scheduled: "scheduled", drafts: "draft", "taken-down": "taken_down", archived: "archived" };
const PAGE = 50;

/** A post that was never published and waits for nobody: only its words are there to open, so its row opens them. */
const firstDraft = (v: PostView) => v.state === "draft" && !v.post.firstPublishedAt && !v.ask && !v.scheduled && !v.post.archivedAt;

/** When a row's post went out or will, or when its draft last changed: its word, its instant and how the table draws it. */
function whenOf(view: PostView): { label: string; at: Date; format: LocalTimeFormat } {
  if (view.post.archivedAt) return { label: "Archived", at: view.post.archivedAt, format: "relative" };
  if (view.scheduled && !view.live) return { label: "Goes live", at: view.scheduled.at, format: "datetime" };
  // Taken down: its state mark says when it came down; this says when it first went up.
  if (view.post.firstPublishedAt) return { label: "Published", at: view.post.firstPublishedAt, format: "date" };
  return { label: "Changed", at: view.post.draftUpdatedAt, format: "relative" };
}

/** The table's When cell, drawn from whenOf. */
function When({ view }: { view: PostView }) {
  const when = whenOf(view);
  return <span className="growth-blog-when"><span>{when.label}</span> <LocalTime at={when.at} format={when.format} /></span>;
}

/**
 * Blog: every post, its state and when it went out (DESIGN 9.2), most recently changed first, with New post to start
 * one and Blog settings beside it. A change to the blog a tool asked for waits at the top. The blog itself is made the
 * first time anyone opens this page, named after the company.
 */
export default async function BlogPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const params = await searchParams;
  const show = textParam(params.show);
  // Opened from a plan (`?plan=`): the post it makes is added to that plan.
  const plan = textParam(params.plan);
  const create = plan ? createBlogPostInPlanAction.bind(null, plan) : createPostAction;
  const state = show ? SHOW[show] : undefined;
  const at = Math.max(0, Number.parseInt(textParam(params.at) ?? "0", 10) || 0);
  const db = getDb();
  const blog = await blogView(db, await ensureBlog(db, user));
  const [views, counts, waiting, figures] = await Promise.all([listBlogPosts(db, { state, limit: PAGE + 1, offset: at }), countBlogPosts(db), waitingForPeople(db, user, "blog_post"), blogFigures(db, 30)]);
  const failing = await failingSchedules(db);
  // The studio's ready blog post drafts made for this person (the studio's seam): New post offers them to start from.
  const drafts = (await listDrafts(db, user, { kind: "blog_post", state: "ready", limit: 20 })).map((d) => ({
    id: d.id,
    name: d.blogPost?.document.head.headline || d.name,
    line: d.blogPost?.document.head.standfirst ?? "",
  }));
  const rows = views.slice(0, PAGE);
  const [looks, week] = await Promise.all([waitingLooks(db, waiting), recentPostViews(db, rows.map((v) => v.post.id))]);
  const archived = state === "archived";
  const any = counts.all + counts.archived > 0;
  const total = counts[state ?? "all"];
  const address = blog.address.replace(/^https?:\/\//, "");
  // The blog's last 30 days, said once in the head (DESIGN 9.2): where it is, what it was read, and what it brought in.
  // Its figures read alike, plain (the tabs below lead to Guides and Forms); a zero is left out of the sentence.
  const sentence: string[] = [`Your blog at ${address}`];
  const brought: string[] = [];
  if (figures.views) brought.push(`${figure(figures.views)} ${figures.views === 1 ? "view" : "views"}`);
  if (figures.guideRequests) brought.push(`${figure(figures.guideRequests)} ${figures.guideRequests === 1 ? "guide request" : "guide requests"}`);
  if (figures.signups) brought.push(`${figure(figures.signups)} ${figures.signups === 1 ? "sign-up" : "sign-ups"}`);
  if (brought.length) {
    sentence.push(" had ");
    brought.forEach((part, i) => {
      if (i > 0) sentence.push(i === brought.length - 1 ? " and " : ", ");
      sentence.push(part);
    });
    sentence.push(" in 30 days.");
  } else sentence.push(blog.livePosts === 0 ? " has no live posts yet." : ".");
  const settings = (
    <NextLink href="/blog/settings" className={buttonClass({ variant: "secondary" })}>
      <Icon name="settings" />
      Blog settings
    </NextLink>
  );
  const rowActions = (v: PostView, name: string) => (
    <PostRowActions id={v.post.id} name={name} live={v.live !== null} archived={v.post.archivedAt !== null} actions={{ duplicate: duplicatePostAction, archive: archivePostAction, restore: restorePostAction }} />
  );
  const showLinks = (
    <SegmentedLinks
      label="Show"
      className="growth-list-filter"
      size="sm"
      value={show && SHOW[show] ? show : "all"}
      href={(v) => (v === "all" ? "/blog" : `/blog?show=${v}`)}
      options={[
        { value: "all", label: "All" },
        { value: "live", label: `Live${counts.live ? ` ${counts.live}` : ""}` },
        { value: "scheduled", label: `Scheduled${counts.scheduled ? ` ${counts.scheduled}` : ""}` },
        { value: "drafts", label: `Drafts${counts.draft ? ` ${counts.draft}` : ""}` },
        { value: "taken-down", label: `Taken down${counts.taken_down ? ` ${counts.taken_down}` : ""}` },
        { value: "archived", label: "Archived" },
      ]}
    />
  );
  return (
    <>
      <PageHead
        title="Blog"
        description={sentence.join("")}
        // One primary action in the first screen: deciding a change that waits for this person leads, then New post.
        actions={any ? <>{settings}<NewPost action={create} openNow={Boolean(plan)} primary drafts={drafts} fromDraft={startFromStudioDraftAction} /></> : settings}
      />
      <PageBody>
        <WaitingForYou items={waiting} looks={looks} />
        {failing.length ? (
          <Alert tone="danger" title={failing.length === 1 ? `${failing[0]!.headline} did not go live at its time` : `${failing.length} scheduled posts did not go live at their time`}>
            Going live keeps failing, so it is tried again every half hour. Open the post to publish it now:{" "}
            {failing.map((f, i) => (
              <span key={f.postId}>
                {i ? ", " : ""}
                <Link asChild>
                  <NextLink href={`/blog/${f.postId}`}>{f.headline}</NextLink>
                </Link>
              </span>
            ))}
            .
          </Alert>
        ) : null}
        {!any ? (
          <EmptyState headingLevel={2} title={BLOG_EMPTY.title} hint={BLOG_EMPTY.hint} action={<NewPost action={create} openNow={Boolean(plan)} label={BLOG_EMPTY.action} drafts={drafts} fromDraft={startFromStudioDraftAction} />} />
        ) : (
          <>
            <Table
              caption="Blog posts"
              stack="line" className="growth-lined growth-blog-table"
              layout="fixed"
              toolbar={
                <ToolbarBand label="Which posts">
                  {showLinks}
                  <span className="fx-toolbar-grow" />
                  <Count>{count(total, "post", "posts")}</Count>
                </ToolbarBand>
              }
            >
              <THead>
                <Tr>
                  <Th>Post</Th>
                  <Th width={132}>Category</Th>
                  <Th width={160}>State</Th>
                  <Th width={200}>When</Th>
                  <Th width={96} numeric>
                    Views, 7 days
                  </Th>
                  <Th width={56}>
                    <span className="fx-sr-only">Actions</span>
                  </Th>
                </Tr>
              </THead>
              <TBody>
                {rows.length === 0 ? (
                  <TableEmpty
                    columns={6}
                    title={archived ? "No archived posts" : state === "live" ? "No live posts" : state === "scheduled" ? "Nothing scheduled" : state === "taken_down" ? "No post taken down" : "No drafts"}
                    hint={archived ? "Archived posts are kept here. Bring one back as a draft from its menu." : state === "taken_down" ? "A post you take down shows here until it goes live again." : undefined}
                  />
                ) : (
                  rows.map((v) => {
                    const name = v.post.headline || UNTITLED_POST;
                    const cover = v.post.draft.head.cover.src;
                    const mark = postStateMark(v.state, user.kind !== "agent", v.takenDownAt);
                    return (
                      <Tr key={v.post.id}>
                        <Td>
                          <IdentCell
                            lead={<span className="growth-blog-thumb" aria-hidden="true">{cover ? <img src={cover} alt="" loading="lazy" /> : <Icon name="notebook-text" size={18} />}</span>}
                            title={
                              <Link asChild>
                                <NextLink href={firstDraft(v) ? `/blog/${v.post.id}/edit` : `/blog/${v.post.id}`}>{name}</NextLink>
                              </Link>
                            }
                            titleText={name}
                            // A translation says its language beside its name: two posts may share a headline.
                            mark={v.post.translationOf ? <Chip size="sm" tone="neutral" title={languageLabel(v.post.language)}>{v.post.language.toUpperCase()}</Chip> : undefined}
                            sub={<span className="growth-blog-slug">{v.address.replace(/^https?:\/\//, "")}</span>}
                          />
                        </Td>
                        <Td>{v.section ? <Chip size="sm" tone="neutral">{v.section.name}</Chip> : <span className="growth-muted">No category</span>}</Td>
                        <Td>
                          <StateMark state={mark.state} label={mark.label} since={mark.since} />
                        </Td>
                        <Td>
                          <When view={v} />
                        </Td>
                        <Td numeric label="Views, 7 days" data-views={week.get(v.post.id) ?? 0}>
                          {/* A post never live has had no readers: nothing is drawn (a phone's line leaves it out). */}
                          {v.post.firstPublishedAt ? figure(week.get(v.post.id) ?? 0) : null}
                        </Td>
                        <Td align="end">
                          {rowActions(v, name)}
                        </Td>
                      </Tr>
                    );
                  })
                )}
              </TBody>
            </Table>
            {at > 0 || views.length > PAGE ? (
              <Pagination
                from={rows.length ? at + 1 : 0}
                to={at + rows.length}
                total={total}
                prevHref={at > 0 ? hrefWith("/blog", { show: show || undefined, at: Math.max(0, at - PAGE) || undefined }) : null}
                nextHref={views.length > PAGE ? hrefWith("/blog", { show: show || undefined, at: at + PAGE }) : null}
              />
            ) : null}
          </>
        )}
      </PageBody>
    </>
  );
}
