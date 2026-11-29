import type { Metadata } from "next";
import { enumParam, textParam } from "@codefox/shared/list/params.ts";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { waitingFor, WAITING_KINDS } from "@/lib/waiting/read";
import { accessRequestRows, pendingAccessRequests } from "@/lib/spaces/access-request";
import { AccessRequests } from "@/components/spaces/AccessRequests";
import { ASKS, InboxPanel } from "@/components/notifications/InboxPanel";
import { WaitingView } from "@/components/waiting/WaitingView";
import { PageHeader } from "@/packages/brand/react/feedback";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import styles from "@/components/notifications/inbox.module.css";
import { PageBand } from "@/components/shell/PageBand";

const VIEWS = ["notices", "waiting"] as const;
type View = (typeof VIEWS)[number];

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  return { title: enumParam((await searchParams).view, VIEWS) === "waiting" ? "Waiting for you" : "Inbox" };
}

/**
 * Inbox (design §9; owner: it said "all caught up" while suggestions waited behind a second tab): what
 * needs this person's yes or no first, each decided right here, then their notifications (the bell's panel, full
 * width, under its own heading, read again while the page is open: components/notifications/useInbox.ts). Its second
 * view is the waiting list alone, with its filters by space and kind, where a space's own line links to
 * (`?view=waiting`); the two views are offered as tabs only while something waits. What reaches a person, and how, is
 * chosen from the panel's own Notification settings, so the head asks for nothing. Requests to edit a space they
 * manage wait here too (`pendingAccessRequests`), counted in the one number the bell's link and the rail say; while
 * the list is drawn, the notices that ask for the same yes or no are left out of the notifications under it, so
 * nothing is listed twice.
 */
export default async function InboxPage({ searchParams }: Props) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const sp = await searchParams;
  const view: View = enumParam(sp.view, VIEWS) ?? "notices";
  const [waiting, requests] = await Promise.all([waitingFor(getDb(), viewer, { limit: 0 }), pendingAccessRequests(getDb(), viewer)]);
  const total = waiting.total + requests.length;
  const space = textParam(sp.space) ?? null;
  const kind = enumParam(sp.kind, WAITING_KINDS) ?? null;
  // A kind filter names a kind of suggestion, so it leaves the requests out; a space filter keeps that space's.
  const shownRequests = kind ? [] : space ? requests.filter((r) => r.space.slug === space) : requests;
  const asking = (level: 2 | 3) =>
    shownRequests.length > 0 && (
      <section className={level === 2 ? "lib-section" : undefined} aria-labelledby="inbox-requests">
        {level === 2 ? <h2 id="inbox-requests">Asking to edit</h2> : <h3 id="inbox-requests">Asking to edit</h3>}
        <AccessRequests requests={accessRequestRows(shownRequests)} showSpace />
      </section>
    );
  return (
    <div className="lib-page">
      <PageBand>
        <PageHeader
          title={view === "waiting" ? "Waiting for you" : "Inbox"}
          description={
            view === "waiting"
              ? "Suggestions, suggested pages, the gardener's suggestions and requests to edit your spaces, waiting for your yes or no."
              : total
                ? `${total === 1 ? "One thing needs" : `${total} things need`} your yes or no. Under ${total === 1 ? "it" : "them"}, your notifications.`
                : "Nothing needs your yes or no. Mentions, replies, shares and changes to what you watch land here."
          }
        />
        {(total > 0 || view === "waiting") && (
          <SegmentedLinks
            label="Your inbox"
            variant="underline"
            value={view}
            options={[
              { value: "notices", label: "Everything" },
              { value: "waiting", label: total ? `Waiting for you (${total})` : "Waiting for you" },
            ]}
            href={(v) => (v === "notices" ? "/inbox" : "/inbox?view=waiting")}
          />
        )}
      </PageBand>
      {view === "waiting" ? (
        <>
          <WaitingView viewer={viewer} space={space} kind={kind} alsoWaiting={shownRequests.length > 0} />
          {asking(2)}
        </>
      ) : (
        <div className={styles.inbox}>
          {total > 0 && (
            <section className="lib-section" aria-labelledby="inbox-waiting">
              <h2 id="inbox-waiting">Needs your yes or no</h2>
              {waiting.total > 0 && <WaitingView viewer={viewer} space={null} kind={null} bare />}
              {asking(3)}
            </section>
          )}
          {/* The panel's own heading, Notifications, names this part. What asks for a yes or no is listed above it. */}
          <div className={styles.page}>
            <InboxPanel footer={false} hideKinds={total > 0 ? ASKS : undefined} />
          </div>
        </div>
      )}
    </div>
  );
}
