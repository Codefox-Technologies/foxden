import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isLinkLive, LINK_SHARING_COPY } from "@codefox/shared/access";
import { EmptyState } from "@brand/react/feedback";
import { LocalTime } from "@brand/react/LocalTime";
import { getMeetingById } from "@/lib/db";
import { resolveMeetingLink } from "@/lib/meeting-links";
import { orgBrand } from "@/lib/org-brand";
import styles from "./share.module.css";
import { withBasePath } from "@codefox/shared/http/base-path";

/**
 * A visitor here has no session, so the layout can only brand the page as the
 * install's home org. The link belongs to one meeting and so to one org —
 * brand the tab (and a chat app's link preview) as that org instead.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>;
}): Promise<Metadata> {
  const { token } = await params;
  const resolved = await resolveMeetingLink(token);
  // An expired link names no meeting: its title must not reach the tab or a link preview.
  const live = !!resolved && isLinkLive({ token, expiresAt: resolved.link.expiresAt }, Date.now());
  const meeting = live && resolved ? await getMeetingById(resolved.meetingId) : null;
  const b = await orgBrand(meeting?.orgId);
  return { title: { absolute: `Shared meeting · ${b.name}` }, icons: { icon: b.mark } };
}

// The link may be revoked or expire between loads — never prerender or cache.
export const dynamic = "force-dynamic";

/**
 * Public meeting share-link view: "anyone with the link can view." No auth —
 * the token IS the entitlement. A read-only page showing the notes and the
 * recording someone chose to share; no dashboard, no editing, no session.
 *
 * A missing or revoked link 404s rather than explaining itself. An expired one
 * says so (and nothing else), so the sharer knows to send a new link.
 */
export default async function SharedMeetingPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const resolved = await resolveMeetingLink(token);
  if (!resolved) notFound();
  if (!isLinkLive({ token, expiresAt: resolved.link.expiresAt }, Date.now())) {
    // The link exists but has lapsed: say so, with nothing about the meeting.
    return (
      <main className="mx-auto flex min-h-dvh max-w-xl items-center justify-center px-4">
        <EmptyState
          moment="notFound"
          headingLevel={1}
          title="This link has expired"
          hint="Ask the person who shared it for a new one."
        />
      </main>
    );
  }
  const meeting = await getMeetingById(resolved.meetingId);
  if (!meeting) notFound();

  const identity = await orgBrand(meeting.orgId);
  const summary = meeting.summary;
  const hasRecording = (meeting.recordings ?? []).length > 0;

  return (
    <div className={styles.shell}>
      <header className={styles.head}>
        <span className={styles.brand}>{identity.name}</span>
        <span className={styles.sharedTag}>{LINK_SHARING_COPY.on}</span>
      </header>
      <main className={styles.main}>
        <h1 className={styles.title}>{meeting.title || "Untitled meeting"}</h1>
        {meeting.startedAt && (
          // The viewer's own clock with its zone named (UTC until the page hydrates): a public page has no session
          // and so no zone of the owner's to borrow, and a bare server time read as UTC with nothing saying so.
          <p className={styles.date}>
            <LocalTime at={meeting.startedAt} format="datetime" />
          </p>
        )}

        {hasRecording && (
          <video className={styles.video} controls preload="metadata" src={withBasePath(`/api/s/${token}/recording`)}>
            <track kind="captions" />
          </video>
        )}

        {summary?.tldr && (
          <section className={styles.section}>
            <h2 className={styles.sectionTitle}>Summary</h2>
            <p className={styles.tldr}>{summary.tldr}</p>
          </section>
        )}

        {summary && summary.decisions.length > 0 && (
          <section className={styles.section}>
            <h2 className={styles.sectionTitle}>Decisions</h2>
            <ul className={styles.list}>
              {summary.decisions.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          </section>
        )}

        {summary && summary.actionItems.length > 0 && (
          <section className={styles.section}>
            <h2 className={styles.sectionTitle}>Action items</h2>
            <ul className={styles.list}>
              {summary.actionItems.map((a) => (
                <li key={a.id}>
                  {a.text}
                  {a.owner ? <span className={styles.owner}>, {a.owner}</span> : null}
                </li>
              ))}
            </ul>
          </section>
        )}

        {summary && summary.topics.length > 0 && (
          <section className={styles.section}>
            <h2 className={styles.sectionTitle}>Topics</h2>
            <div className={styles.chips}>
              {summary.topics.map((t, i) => (
                <span key={i} className={styles.chip}>
                  {t}
                </span>
              ))}
            </div>
          </section>
        )}

        {!summary && !hasRecording && (
          <p className={styles.empty}>This meeting has no notes or recording yet.</p>
        )}
      </main>
    </div>
  );
}
