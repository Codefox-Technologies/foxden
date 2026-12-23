import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { decides, getPost } from "@/lib/social/posts";
import { networksWords } from "@/lib/outward/sources/post";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { Link } from "@/packages/brand/react/Link";
import { workspaceBrand } from "@/lib/settings/workspace";
import { deletePostAction, draftPostAction, duplicatePostAction, fitPostAction, savePostAction } from "../actions";
import { aiReady } from "@/lib/ai/client";
import { composerStudio } from "../studio";
import { discardDraftAction, makeImageAction, pickAction, restoreDraftAction } from "@/app/(app)/studio/actions";
import { NETWORKS } from "@/lib/social/networks";
import { Composer } from "../Composer";
import { composerData, composerPost } from "../data";
import { PostStatus } from "./PostStatus";
import { Standouts } from "./Standout";
import { postStandoutsOf } from "@/lib/social/standout";
import { followUpOf } from "@/lib/social/follow-up";
import { addNoteAction, createShareLinkAction, deleteNoteAction, editNoteAction, queuePostAction, refreshShareLinkAction, releaseShareLinkAction, resolveCommentAction, revokeShareLinkAction, releasePostAction, repeatPostAction, shortenAddressesAction, shortenPostLinkAction, stopRepeatsAction, unshortenPostLinkAction } from "./actions";
import { longAddresses, postShortLink, shortPrefixes } from "@/lib/social/shorten";
import { notesPanel } from "@/lib/social/notes";
import { NotesDrawer } from "@/components/social/NotesDrawer";
import { ShareDrawer } from "@/components/social/ShareDrawer";
import { listShareLinks, mayShare } from "@/lib/social/share-links";
import { snapshotOf } from "@/lib/social/share-snapshot";
import { queueOffer } from "@/lib/social/queue";
import { ReleaseControls, RepeatStrip } from "./PostControls";
import { repeatOf } from "@/lib/social/repeats";
import { POST_STATE_COPY } from "@/lib/social/words";
import { getStudioSettings } from "@/lib/studio/settings";
import { postTagging } from "@/lib/revenue/sites";
import { listVideosAction } from "../video-actions";

export const metadata: Metadata = { title: "Post" };
export const dynamic = "force-dynamic";

export default async function PostPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const db = getDb();
  const post = await getPost(db, user, id);
  if (!post) notFound();
  const editing = post.state === "draft";
  const panel = await notesPanel(db, user, post);
  const links = await listShareLinks(db, post);
  const notes = (
    <>
      <NotesDrawer postId={post.id} postName={post.name} notes={panel.notes} events={panel.events} people={panel.people} viewerId={user.id} actions={{ add: addNoteAction, edit: editNoteAction, remove: deleteNoteAction, resolve: resolveCommentAction }} />
      <ShareDrawer
        postId={post.id}
        postName={post.name}
        seen={snapshotOf(post).print}
        links={links.map((l) => ({ ...l, endsAt: l.endsAt?.toISOString() ?? null, createdAt: l.createdAt.toISOString() }))}
        mayShare={mayShare(user, post)}
        actions={{ create: createShareLinkAction, release: releaseShareLinkAction, refresh: refreshShareLinkAction, revoke: revokeShareLinkAction }}
      />
    </>
  );
  if (!editing) {
    // A queued ask whose time passed is released at the next free posting time from the click: the page names it.
    const passed = post.state === "waiting" && post.inQueue && (!post.askedFor || post.askedFor.getTime() - Date.now() <= 60_000);
    const offer = passed ? await queueOffer(db, post) : null;
    const short = await postShortLink(db, post);
    const set = post.repeat ? await repeatOf(db, { repeatId: post.repeat.id, repeatIndex: post.repeat.index }) : null;
    const standouts = await postStandoutsOf(db, post.id);
    const better = standouts.length ? <Standouts postId={post.id} standouts={standouts} followUp={await followUpOf(db, post.id)} mayDraft={user.kind !== "agent" && (!post.ownerId || post.ownerId === user.id)} /> : null;
    const strip = set ? <RepeatStrip postId={post.id} index={set.index} times={set.times} stopped={!!set.stoppedAt} items={set.posts.map((x) => ({ id: x.id, index: x.index, at: x.at?.toISOString() ?? null, state: x.state, words: POST_STATE_COPY[x.state].label }))} stop={stopRepeatsAction} /> : null;
    return <PostStatus post={post} viewer={user} logo={workspaceBrand()?.logoUrl ?? null} queueNext={offer && "at" in offer ? offer.at : null} notes={notes} short={short} repeat={strip} standout={better} />;
  }
  const [data, queue, short, studio, helpers, tagging, prefixes] = await Promise.all([composerData(db, user), queueOffer(db, post), postShortLink(db, post), composerStudio(db, user), aiReady("fast"), postTagging(db), shortPrefixes(db)]);
  const shortening = { short: short ? { code: short.code, to: short.to, clicks: short.clicks } : null, longCount: longAddresses(post, prefixes).filter((u) => u !== post.link?.url).length, shorten: shortenPostLinkAction, shortenWords: shortenAddressesAction, unshorten: unshortenPostLinkAction };
  const notices = (
    <>
      {post.sentBackAt ? (
        <Alert tone="warning" title={`Sent back by ${post.sentBackByName ?? "a person"}`}>
          {post.sentBackReason} <span className="growth-muted">(<LocalTime at={post.sentBackAt} format="relative" />)</span>
        </Alert>
      ) : null}
      {post.madeFrom?.kind === "blog_post" ? (
        <p className="growth-muted">
          From the blog{post.madeFrom.title ? `: ${post.madeFrom.title}` : ""}. <Link href={`/blog/${post.madeFrom.key}`}>See the blog post</Link>
        </p>
      ) : null}
      {post.madeFrom?.kind === "follow_up" ? (
        <p className="growth-muted">
          A follow-up to a post that did much better than usual. <Link href={`/posts/${post.madeFrom.post}`}>See that post</Link>
        </p>
      ) : null}
      {post.repeat ? (
        <Alert tone="info" title={`Repeat ${post.repeat.index} of ${post.repeat.times}`}>
          A post of its own: changing it changes no other repeat.
        </Alert>
      ) : null}
      {post.earlier.length ? (
        <Alert tone="info" title="It did not go before it was changed">
          {post.earlier.map((e) => `${NETWORKS[e.network].label}: ${e.failureDetail ?? "did not go"}`).join(" ")} Publishing it now makes new lines for the accounts chosen below.
        </Alert>
      ) : null}
    </>
  );
  return (
    <Composer
      post={composerPost(post)}
      accounts={data.accounts.filter((a) => (post.ownerId ? a.whose === "mine" : a.whose === "company"))}
      images={data.images}
      canBeOwn={false}
      series={data.series}
      faces={data.faces}
      plan={data.plan}
      queue={data.queue}
      notices={notices}
      headActions={notes}
      shortening={shortening}
      tagging={tagging}
      save={savePostAction}
      remove={deletePostAction}
      duplicate={duplicatePostAction}
      studio={studio ? { ...studio, draft: draftPostAction, discard: discardDraftAction, restore: restoreDraftAction, pick: pickAction } : undefined}
      fit={helpers ? fitPostAction : undefined}
      pictures={(await aiReady("image")) ? { make: makeImageAction, say: (await getStudioSettings(db)).sayAiPictures } : undefined}
      videos={{ list: listVideosAction }}
    >
      {post.ownerId && post.ownerId !== user.id ? null : (
        <ReleaseControls postId={post.id} version={post.version} mayRelease={decides(user, post)} where={networksWords(post.accounts.map((a) => a.network))} plannedAt={post.publishAt?.toISOString() ?? null} release={releasePostAction} variant="bar" queue={queue} addToQueue={queuePostAction} repeat={{ run: repeatPostAction, seriesWeekday: post.series?.weekday ?? null, linkedin: post.accounts.some((a) => a.network === "linkedin"), busy: data.plan.items.map((i) => i.at) }} />
      )}
    </Composer>
  );
}
