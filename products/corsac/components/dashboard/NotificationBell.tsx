"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { NotificationBell as Bell, type NotificationItem, type NotificationTone } from "@/packages/brand/react/Notifications";
import { useEmailPreferences } from "@/packages/brand/react/use-email-preferences";
import styles from "./dashboard.module.css";

/**
 * The dashboard's in-app notification feed (migration 0020): a bell with an
 * unread badge, and the suite's notification panel
 * (`packages/brand/react/Notifications.tsx`) over recent lifecycle events: a
 * recipient signed or declined, a document completed. The trigger, the
 * popover, the fetch, the 30s poll and the mark-read/clear mutations are the
 * library's `NotificationBell`; what stays here is how a row reads and where
 * it goes.
 *
 * Opening the panel no longer marks everything read. It did, which made the
 * Unread tab empty the moment you could see it; a row is read when you open
 * it or tick it, or all at once from Mark all read, as in Pulse.
 */

interface FeedRow {
  id: string;
  event: string;
  documentId: string | null;
  documentTitle: string;
  actorName: string | null;
  readAt: string | null;
  createdAt: string;
}

type Item = NotificationItem & { documentId: string | null };

const glyph = (d: string) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
);
const IconSigned = glyph("M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z");
const IconComplete = glyph("M20 6 9 17l-5-5");
const IconDeclined = glyph("M18 6 6 18M6 6l12 12");
const IconExpired = glyph("M12 6v6l4 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z");

const EVENTS: Record<string, { tone: NotificationTone; icon: ReactNode }> = {
  "recipient.signed": { tone: "accent", icon: IconSigned },
  "document.completed": { tone: "success", icon: IconComplete },
  "recipient.declined": { tone: "danger", icon: IconDeclined },
  "document.expired": { tone: "warning", icon: IconExpired },
};

/** A feed row as the panel draws it: who, what, on which document. */
function toItem(n: FeedRow): Item {
  const who = n.actorName ?? "Someone";
  const doc = <strong>{n.documentTitle}</strong>;
  const kind = EVENTS[n.event];
  let title: ReactNode = doc;
  let label = n.documentTitle;
  switch (n.event) {
    case "recipient.signed":
      title = <><strong>{who}</strong> signed {doc}</>;
      label = `${who} signed ${n.documentTitle}`;
      break;
    case "recipient.declined":
      title = <><strong>{who}</strong> declined to sign {doc}</>;
      label = `${who} declined to sign ${n.documentTitle}`;
      break;
    case "document.completed":
      title = <>{doc} is complete. Everyone has signed.</>;
      label = `${n.documentTitle} is complete`;
      break;
    case "document.expired":
      title = <>{doc} expired before everyone signed.</>;
      label = `${n.documentTitle} expired`;
      break;
  }
  return {
    id: n.id,
    createdAt: n.createdAt,
    readAt: n.readAt,
    documentId: n.documentId,
    title,
    label,
    // A completion is the document's own news, so it carries no one's face.
    actor: n.event.startsWith("document.") || !n.actorName ? null : { name: n.actorName },
    icon: kind?.icon,
    tone: kind?.tone,
  };
}

/** The feed's rows off the wire: `{ data }`, as the dashboard's API says it. */
function rowsOf(body: unknown): FeedRow[] {
  return (body as { data: FeedRow[] }).data;
}

/**
 * Where the bell sits. In the rail (desktop) the panel flies out from the
 * bell's right; in the mobile bar it drops below, right-aligned. The panel is
 * the suite's Popover, which lives in the top layer, so the rail's `overflow`
 * and its sticky stacking context do not clip it.
 */
export default function NotificationBell({ placement = "bar" }: { placement?: "rail" | "bar" }) {
  const router = useRouter();
  const inRail = placement === "rail";
  // Per-topic choices (in the feed, and email at once or off), read only when the settings open.
  const email = useEmailPreferences("/api/notifications/preferences");
  return (
    <Bell
      feed={{ list: "/api/notifications", rows: rowsOf }}
      toItem={toItem}
      onOpen={(n) => {
        if (n.documentId) router.push(`/documents/${n.documentId}`);
      }}
      side={inRail ? "right" : "bottom"}
      align={inRail ? "start" : "end"}
      className={inRail ? styles.bellRail : styles.bellRoot}
      triggerClassName={styles.bellBtn}
      emptyHint="Signatures, declines, completed and expired documents land here."
      email={email}
      // A hidden tab gets a Chrome notice for news, worded as its row reads and opening the document.
      desktop={{
        toNotice: (n) => ({ title: "Corsac Sign", body: toItem(n).label, tag: `corsac-${n.id}` }),
        onOpen: (n) => {
          if (n.documentId) router.push(`/documents/${n.documentId}`);
        },
      }}
    />
  );
}
