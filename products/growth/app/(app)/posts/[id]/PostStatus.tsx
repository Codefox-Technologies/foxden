import type { ReactNode } from "react";
import { HEAD } from "@/lib/brand/head";
import { CopyField } from "@/packages/brand/react/copy";
import { READS_FIGURES_BY_LINK } from "@/lib/social/services";
import { Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { TimesIn } from "@/components/shell/TimesIn";
import { postMark } from "@/components/calendar/entry";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import { StateMark } from "@/components/moments/StateMark";
import { EditorHead } from "@/components/shell/EditorChrome";
import { PreviewTabs } from "@/components/social/PreviewTabs";
import { imagePath } from "@/lib/design/images";
import type { User } from "@/lib/auth/session";
import { NETWORKS } from "@/lib/social/networks";
import type { Rendition } from "@/lib/social/networks/types";
import { askedWhere, askPrint, checkPost, decides, type PostView } from "@/lib/social/posts";
import { BY_HAND, BY_HAND_COPY, linesTitle, TARGET_STATE_COPY } from "@/lib/social/words";
import { canManage } from "@/lib/auth/require";
import { ByHandPanel } from "@/components/social/ByHandPanel";
import { byHandDocument, byHandVideo, copyParts, pictureFile } from "@/lib/social/by-hand";
import { changeTimeAction, markPostedByHandAction, publishAgainAction, releaseWaitingPostAction, resolveTargetAction, sendBackPostAction, unschedulePostAction } from "./actions";
import { PublishAgain, ScheduledControls, TargetActions, WaitingDecision } from "./PostControls";
import { Results } from "./Results";

export function PostStatus({ post, viewer, logo, queueNext = null, notes = null, short = null, repeat = null, standout = null }: { post: PostView; viewer: User; logo: string | null; queueNext?: string | null; notes?: ReactNode; short?: { id: string; code: string; clicks: number } | null; repeat?: ReactNode; standout?: ReactNode }) {
  const decider = decides(viewer, post);
  // Every account, or, publishing again, only the lines that did not go.
  const where = askedWhere(post);
  const frozen = (post.frozen ?? null) as Record<string, Rendition> | null;
  const current = checkPost(post).targets;
  // The cover of its video as each rendition froze it, not only as the library has it now.
  const pictures = { ...Object.fromEntries(post.media.map((m) => [m.imageId, m.name ? imagePath(m.name) : null])), ...post.covers };
  const deciderWords = post.ownerId ? (post.ownerName ?? "its owner") : `a person who can manage ${HEAD.place}`;
  const failedLines = post.targets.filter((t) => t.state === "failed").map((t) => {
    const account = post.accounts.find((a) => a.id === t.accountId);
    return `${account?.networkLabel ?? NETWORKS[t.network].label}, ${account?.handle ?? "an account"}`;
  });
  const tried = post.targets.some((t) => t.firstAttemptAt);

  const previews = (frozen ? post.accounts.map((a) => ({ account: a, rendition: frozen[a.id] })) : current.map((c) => ({ account: c.account, rendition: c.rendered.rendition })))
    .filter((x): x is { account: (typeof post.accounts)[number]; rendition: Rendition } => !!x.rendition)
    .map(({ account, rendition }) => ({ accountId: account.id, network: account.network, networkLabel: account.networkLabel, handle: account.handle, displayName: account.displayName, practice: account.practice, whose: account.whose, rendition, went: post.targets.some((t) => t.accountId === account.id && t.state === "published") }));

  return (
    <div className="growth-post">
      <EditorHead
        name={post.name}
        heading={false}
        state={post.state === "waiting" ? undefined : <StateMark state={postMark(post)} label={post.words} />}
        actions={
notes
        }
      />
      <div className="growth-post-body">
        <section className="growth-post-thing" aria-label={post.targets.some((t) => t.state === "published") ? "What each account got" : "What each account gets"}>
          <h1 className="growth-cmp-title">{post.name}</h1>
          {post.series || post.whose !== "company" || post.preparedByAgent ? (
            <p className="growth-muted">
              {[post.series ? `${post.series.name}.` : "", post.whose === "company" ? "" : `Posted as ${post.whose === "mine" ? "you" : (post.ownerName ?? "a person")}.`, post.preparedByAgent ? "Drafted by your agent." : ""].filter(Boolean).join(" ")}
            </p>
          ) : null}
          {previews.length ? <PreviewTabs previews={previews} pictures={pictures} logos={{ company: logo, me: null }} /> : <p className="growth-muted">It has no account to go to.</p>}
        </section>
        <section className="growth-post-side">
          {repeat}
          {standout}
      {post.state === "waiting" ? (
        <WaitingDecision
          postId={post.id}
          version={post.askedVersion ?? post.version}
          asked={askPrint(post)}
          askedFor={post.askedFor?.toISOString() ?? null}
          askedBy={post.askedByName}
          askedAt={post.askedAt?.toISOString() ?? null}
          note={post.askNote}
          queueNext={queueNext}
          where={where}
          decide={decider}
          waitingFor={`To ${where}. Waiting for ${deciderWords}: only they release it, or send it back, on this page.`}
          release={releaseWaitingPostAction}
          sendBack={sendBackPostAction}
        />
      ) : null}
      {post.state === "scheduled" && post.publishAt ? (
        <section className="growth-post-scheduled" aria-labelledby="growth-post-scheduled-title">
          <SectionHead id="growth-post-scheduled-title" title="Scheduled" aside="Nothing goes before its time. Changing anything else first takes it off the schedule." />
          <p className="growth-post-scheduled-when">
            Goes <LocalTime at={post.publishAt} format="datetime" /> to {where}.
          </p>
          <ScheduledControls postId={post.id} publishAt={post.publishAt.toISOString()} mayChange={decider} unschedule={unschedulePostAction} changeTime={changeTimeAction} />
        </section>
      ) : null}
      {post.targets.length && post.state !== "scheduled" && (post.state !== "waiting" || tried) ? (
        <section className="growth-post-scheduled" aria-labelledby="growth-post-lines-title">
          <SectionHead
            id="growth-post-lines-title"
            title={whereTitle(post)}
            aside={post.targets.some((t) => t.state === "published") ? "To change or remove a post that went, do it on the network." : undefined}
          />
            <ul className="growth-post-targets" aria-label={whereTitle(post)}>
              {post.targets.map((t) => {
                const account = post.accounts.find((a) => a.id === t.accountId);
                const copy = t.markedAt && t.state === "published" ? BY_HAND_COPY.posted : t.route === "manual" && t.state === "queued" ? BY_HAND_COPY.due : TARGET_STATE_COPY[t.state];
                const label = account?.networkLabel ?? NETWORKS[t.network].label;
                return (
                  <li key={t.accountId} className="growth-post-target">
                    <span className="growth-social-account-mark" aria-hidden="true">
                      <NetworkMark channel={t.network} size="lg" named={label} />
                    </span>
                    <span className="growth-stack-tight">
                      <span className="growth-social-account-name">
                        {label}, {account?.handle ?? "an account"}
                      </span>
                      <span className="growth-muted">
                        {t.publishedAt ? (
                          <>
                            Published <LocalTime at={t.publishedAt} format="datetime" zone={false} />
                          </>
                        ) : t.firstAttemptAt ? (
                          <>
                            {t.state === "by_hand" ? "Due" : "Sent"} <LocalTime at={t.firstAttemptAt} format="datetime" zone={false} />
                          </>
                        ) : t.nextAttemptAt ? (
                          <>
                            Goes <LocalTime at={t.nextAttemptAt} format="datetime" zone={false} />
                          </>
                        ) : null}
                      </span>
                      {t.remoteUrl && t.state === "published" ? (
                        <span>
                          <Link href={t.remoteUrl} external>
                            Open on {label}
                          </Link>
                        </span>
                      ) : null}
                      {t.state !== "published" && t.failureDetail ? <span>{colonLower(t.failureDetail)}</span> : null}
                      {t.state === "by_hand" ? (
                        <ByHandPanel
                          postId={post.id}
                          accountId={t.accountId}
                          parts={copyParts({ rendition: ((post.frozen ?? {}) as Record<string, Rendition>)[t.accountId] ?? null, text: post.text, network: t.network, place: account?.place ?? null, link: post.link?.url ?? null })}
                          pictures={[
                            ...post.media.filter((m) => m.name).map((m, i) => ({ href: imagePath(m.name!), name: pictureFile(i, m.name!), alt: m.alt })),
                            // The file as the line's frozen rendition names it.
                            ...byHandVideo(post, t.accountId),
                            ...byHandDocument(post, t.accountId).map((d) => ({ href: d.href, name: d.name, alt: null })),
                          ]}
                          profileUrl={account?.profileUrl ?? null}
                          network={account?.networkLabel ?? label}
                          figures={account?.route === "service" && !!account.service && READS_FIGURES_BY_LINK[account.service]}
                          mayMark={viewer.kind !== "agent" && (post.ownerId ? post.ownerId === viewer.id : canManage(viewer))}
                          mark={markPostedByHandAction}
                        />
                      ) : null}
                      {t.markedAt && t.state === "published" ? <span className="growth-muted">Posted by hand, marked <LocalTime at={t.markedAt} format="datetime" zone={false} />. {t.remoteId ? "" : BY_HAND.noFigures}</span> : null}
                      <CommentLine post={post} accountId={t.accountId} label={label} />
                    </span>
                    <span className="growth-actions growth-social-account-trail">
                      {t.state === "published" && t.publishedAt && !t.markedAt ? null : (
                        <Chip size="sm" tone={copy.tone}>
                          {copy.label}
                        </Chip>
                      )}
                      <TargetActions postId={post.id} accountId={t.accountId} state={t.state} network={label} mayRelease={decider && post.state !== "waiting"} resolve={resolveTargetAction} />
                    </span>
                  </li>
                );
              })}
            </ul>
            <TimesIn />
            {short ? (
              <p>
                <Link href={`/links/${short.id}`}>
                  Its short link go/{short.code}: {short.clicks === 1 ? "1 click" : `${short.clicks.toLocaleString("en-GB")} clicks`}
                </Link>
              </p>
            ) : null}
            {decider && post.state !== "waiting" ? <PublishAgain postId={post.id} lines={failedLines} again={publishAgainAction} /> : null}
        </section>
      ) : null}
      <Results post={post} />
        </section>
      </div>
    </div>
  );
}

/** A network's reason after a colon reads on in the sentence, not as a new one. */
const colonLower = (said: string): string => said.replace(/: ([A-Z])(?=[a-z])/g, (_, first: string) => `: ${first.toLowerCase()}`);

const whereTitle = (post: Pick<PostView, "targets">): string => linesTitle(post.targets.map((t) => t.state));

/** One that did not go, or is not known, gives its words in a CopyField to post by hand: it is never resent. */
function CommentLine({ post, accountId, label }: { post: PostView; accountId: string; label: string }) {
  const c = post.comments.find((x) => x.accountId === accountId);
  if (!c) return null;
  const words = ((post.frozen ?? {}) as Record<string, Rendition>)[accountId]?.comment?.text ?? "";
  if (c.state === "sent")
    return (
      <span className="growth-post-lines-comment">
        <span>
          First comment: posted {c.sentAt ? <LocalTime at={c.sentAt} format="time" zone={false} /> : null}
          {c.remoteUrl ? (
            <>
              {", "}
              <Link href={c.remoteUrl} external>
                Open the comment
              </Link>
            </>
          ) : null}
        </span>
      </span>
    );
  if (c.state === "with_post") return <span className="growth-post-lines-comment">First comment: sent with the post through your posting service, which does not say on its own whether it went.</span>;
  if (c.state === "after_post" || c.state === "queued" || c.state === "sending") return <span className="growth-post-lines-comment">First comment: goes right after the post.</span>;
  return (
    <span className="growth-post-lines-comment">
      <span>
        {c.state === "unknown" ? "First comment: not known." : "First comment: did not go."} {c.failureDetail ? colonLower(c.failureDetail) : null}
      </span>
      {words ? (
        <>
          <CopyField prose value={words} label={`The first comment for ${label}`} />
          <span className="growth-muted">Post it by hand under the post.</span>
        </>
      ) : null}
    </span>
  );
}
