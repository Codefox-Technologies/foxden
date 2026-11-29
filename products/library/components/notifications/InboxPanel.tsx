"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { NOTIFICATION_SETTINGS_HREF } from "@/lib/notifications/words";
import type { InboxEntry } from "@/lib/notifications/inbox";
import { NotificationPanel, type NotificationEmailSettings, type NotificationItem, type NotificationTone } from "@/packages/brand/react/Notifications";
import { toastError } from "@/packages/brand/react/toast-store";
import { useEmailPreferences } from "@/packages/brand/react/use-email-preferences";
import { useInbox } from "./useInbox";

const glyph = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d}
  </svg>
);
const IconOpened = glyph(<><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>);
// Watch's own mark (components/watches/icons.tsx): a ringing bell, never the eye a room's opening wears.
const IconWatch = glyph(<><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" /><path d="M10.268 21a2 2 0 0 0 3.464 0" /><path d="M22 8c0-2.3-.8-4.3-2-6" /><path d="M4 2C2.8 3.7 2 5.7 2 8" /></>);
const IconReading = glyph(<path d="M4 19.5V5a2 2 0 0 1 2-2h14v16H6a2 2 0 0 0-2 2Zm0 0A2 2 0 0 0 6 22h14" />);
const IconQuestion = glyph(<><circle cx="12" cy="12" r="10" /><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01" /></>);
const IconGate = glyph(<><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>);
const IconMention = glyph(<><circle cx="12" cy="12" r="4" /><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" /></>);
const IconComment = glyph(<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z" />);
const IconSuggest = glyph(<><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></>);
const IconDone = glyph(<path d="M20 6 9 17l-5-5" />);
const IconClash = glyph(<><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4M12 17h.01" /></>);
const IconShare = glyph(<><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4" /></>);
const IconKey = glyph(<><circle cx="7.5" cy="15.5" r="5.5" /><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3" /></>);

/** Each kind's badge (design §9): phase 2's room activity, and phase 3's (lib/notifications/topics.ts). */
const KINDS: Record<string, { tone: NotificationTone; icon: ReactNode }> = {
  "room.opened": { tone: "accent", icon: IconOpened },
  "room.reading": { tone: "success", icon: IconReading },
  "room.question": { tone: "warning", icon: IconQuestion },
  "gate.approval": { tone: "warning", icon: IconGate },
  "comment.mention": { tone: "accent", icon: IconMention },
  "page.mention": { tone: "accent", icon: IconMention },
  "comment.reply": { tone: "neutral", icon: IconComment },
  "proposal.opened": { tone: "accent", icon: IconSuggest },
  "proposal.decided": { tone: "success", icon: IconDone },
  "watch.changed": { tone: "neutral", icon: IconWatch },
  "watch.thread": { tone: "neutral", icon: IconComment },
  "clash.opened": { tone: "warning", icon: IconClash },
  "clash.unsaved": { tone: "warning", icon: IconClash },
  "share.received": { tone: "accent", icon: IconShare },
  "credential.flagged": { tone: "danger", icon: IconKey },
  "waiting.summary": { tone: "warning", icon: IconSuggest },
  "space.added": { tone: "accent", icon: IconShare },
  "space.right-changed": { tone: "neutral", icon: IconShare },
  "space.archived": { tone: "neutral", icon: IconShare },
  "space.restored": { tone: "success", icon: IconShare },
  "space.deleted": { tone: "warning", icon: IconShare },
  "space.access-requested": { tone: "warning", icon: IconGate },
  "room.followup": { tone: "accent", icon: IconComment },
  "gate.asked": { tone: "neutral", icon: IconGate },
  "gate.answered": { tone: "neutral", icon: IconGate },
  "gate.accepted": { tone: "success", icon: IconGate },
  "gate.verified": { tone: "success", icon: IconGate },
  "gate.nominated": { tone: "neutral", icon: IconGate },
};

export type Item = NotificationItem & { href: string; kind: string };

/**
 * The notices that ask for the same yes or no Waiting for you lists (a suggestion to review, a request to edit, the
 * summary of what waits): left out of the Inbox's notifications while that list is drawn above them. Waiting for you
 * itself is one list, `waitingFor` and `pendingAccessRequests`, which the bell links to with its count (
 * the bell's own "Waiting for you" tab was a different list of notices, 14 against the Inbox's 4).
 */
export const ASKS: readonly string[] = ["proposal.opened", "space.access-requested", "waiting.summary"];

export function toItem(n: InboxEntry): Item {
  const kind = KINDS[n.kind];
  return {
    id: n.id,
    kind: n.kind,
    createdAt: n.createdAt,
    readAt: n.readAt,
    href: n.href,
    title: n.title,
    label: n.title,
    body: n.body,
    actor: n.actorName ? { name: n.actorName } : null,
    icon: kind?.icon,
    tone: kind?.tone,
    context: n.context,
  };
}

/**
 * Library's inbox (design §9) in the suite's notification panel (`packages/brand/react/Notifications.tsx`):
 * on /inbox as a page (the bell is the suite's `NotificationBell`, components/shell/InboxBell.tsx, which reuses
 * `toItem`). A row opens where it points and is read when opened or
 * ticked; nothing is read by looking at the list. Its settings buttons open the suite's notification settings modal
 * over /api/notifications/email (each topic in the inbox or not, by email at once, in the digest or off, and the
 * digest's schedule) without leaving the page. In the bell, the bell owns the modal (`onOpenSettings`).
 */
export function InboxPanel({ onNavigate, footer = true, onOpenSettings, email: given, hideKinds }: { onNavigate?: () => void; footer?: boolean; onOpenSettings?: () => void; email?: NotificationEmailSettings; /** Kinds of notice left out of the list (`ASKS`, while the Inbox draws Waiting for you above it). */ hideKinds?: readonly string[] }) {
  const router = useRouter();
  const inbox = useInbox();
  const own = useInboxSettings(onNavigate);
  return (
    <NotificationPanel
      items={inbox.rows?.filter((n) => !hideKinds?.includes(n.kind)).map(toItem)}
      failed={inbox.failed}
      onRetry={inbox.load}
      onOpen={(n) => {
        if (!n.readAt) inbox.markRead([n.id]);
        onNavigate?.();
        router.push(n.href);
      }}
      onMarkRead={inbox.markRead}
      onMarkAllRead={() => inbox.markRead()}
      onDismiss={inbox.clear}
      onClearAll={() => inbox.clear()}
      email={given ?? own}
      onOpenSettings={onOpenSettings}
      emptyHint="Mentions, replies, suggestions, pages shared with you, changes to what you watch and activity in your rooms land here."
      footer={
        footer ? (
          <>
            <Link href="/inbox" onClick={onNavigate}>See everything</Link>
            <Link href="/inbox?view=waiting" onClick={onNavigate}>Waiting for you</Link>
          </>
        ) : undefined
      }
    />
  );
}

/**
 * The person's notification settings as the suite's settings modal reads them: Library's choices over
 * /api/notifications/email, and its link to the digest's hour and the rest routed in the app.
 */
export function useInboxSettings(onNavigate?: () => void): NotificationEmailSettings {
  const router = useRouter();
  const email = useEmailPreferences("/api/notifications/email");
  // The modal says it in place (its alert); a toast says it too. Both reads and saves here are the person's own:
  // the hook reads only as the modal opens. A save that fails has put the choices back already.
  const { failed, saving, preferences } = email;
  const wasSaving = useRef(false);
  useEffect(() => {
    const ended = wasSaving.current && !saving;
    wasSaving.current = saving;
    if (ended && failed) toastError("Your notification settings were not saved", new Error(""));
  }, [saving, failed]);
  useEffect(() => {
    if (failed && preferences === undefined) toastError("Could not read your notification settings", new Error(""));
  }, [failed, preferences]);
  return {
    ...email,
    href: NOTIFICATION_SETTINGS_HREF,
    onNavigate: (href) => {
      onNavigate?.();
      router.push(href);
    },
  };
}

export { useInbox };
