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

/** A visitor has no session, so brand the tab and link preview as the org the link belongs to. */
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

// The link may be revoked or expire between loads: never prerender or cache.
export const dynamic = "force-dynamic";

/**
 * Public and read-only: the token is the entitlement. A missing or revoked link 404s without explaining; an
 * expired one says so and nothing else.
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
          // The viewer's own clock with its zone named: a public page has no zone of the owner's to borrow.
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
