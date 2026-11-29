"use client";

import type { ReactNode } from "react";
import { DoorOpen, FileText, Share2 } from "lucide-react";
import { NotificationBell as Bell, type NotificationItem, type NotificationTone } from "@brand/react/Notifications";
import { useEmailPreferences } from "@brand/react/use-email-preferences";
import { Icon } from "@brand/react/icons";
import type { FeedRow, NotificationKind } from "@/lib/notifications";

/**
 * Arctic's bell (lib/notifications.ts writes its rows): the suite's
 * `NotificationBell`, which brings the trigger, the popover, the 30s poll,
 * mark-read and clear, the settings modal and the palette commands. What stays
 * here is how a row reads and where it goes (the meeting it is about).
 *
 * The poll runs while the tab is hidden too (no `whileVisible`), so a bot that
 * cannot get in still reaches a person on another tab as a desktop notice: the
 * bell's `desktop` option, governed by the settings modal's Desktop row. This
 * is the one place Arctic announces the bot; the meetings page no longer fires
 * a notice of its own. The meetings stream (/api/events) is not used for the
 * feed: the poll is enough for news that waits for a person anyway.
 */

type Item = NotificationItem & { meetingId: string | null };

const KINDS: Record<NotificationKind, { tone: NotificationTone; icon: ReactNode }> = {
  bot_failed: { tone: "danger", icon: <Icon name="bot" className="h-4 w-4" aria-hidden="true" /> },
  bot_waiting: { tone: "warning", icon: <DoorOpen className="h-4 w-4" aria-hidden="true" /> },
  meeting_shared: { tone: "accent", icon: <Share2 className="h-4 w-4" aria-hidden="true" /> },
  notes_ready: { tone: "success", icon: <FileText className="h-4 w-4" aria-hidden="true" /> },
};

/**
 * A row's sentence, plain: the panel's accessible label and the desktop notice's words. Fixed templates around the
 * meeting's title and, for a share, the sharer's name; nothing else from the meeting ever reaches a row or a notice.
 */
export function sentenceOf(n: Pick<FeedRow, "kind" | "meetingTitle" | "actorName">): { title: string; body?: string } {
  const title = n.meetingTitle || "your meeting";
  switch (n.kind) {
    case "bot_failed":
      return { title: `The notetaker couldn't join ${title}`, body: "Open the meeting to see why and try again." };
    case "bot_waiting":
      return { title: `Admit the notetaker to ${title}`, body: "It is waiting in the lobby. Let it in from the meeting's participants list." };
    case "meeting_shared":
      return { title: `${n.actorName || "Someone"} shared ${title} with you` };
    case "notes_ready":
      return { title: `Notes are ready for ${title}` };
  }
}

function toItem(n: FeedRow): Item {
  const said = sentenceOf(n);
  const kind = KINDS[n.kind];
  return {
    id: n.id,
    createdAt: n.createdAt,
    readAt: n.readAt,
    meetingId: n.meetingId,
    title: said.body ? (
      <>
        <strong>{said.title}</strong>. {said.body}
      </>
    ) : (
      said.title
    ),
    label: said.body ? `${said.title}. ${said.body}` : said.title,
    // A share has a person behind it; the bot's news and the notes are the meeting's own.
    actor: n.kind === "meeting_shared" && n.actorName ? { name: n.actorName } : null,
    icon: kind?.icon,
    tone: kind?.tone,
  };
}

/** The feed's rows off the wire: `{ data }`, as Corsac's says it. */
const rowsOf = (body: unknown) => (body as { data: FeedRow[] }).data;

export function ArcticBell({ placement, onOpenMeeting }: { placement: "rail" | "bar"; onOpenMeeting: (id: string) => void }) {
  const inRail = placement === "rail";
  // The three topics' in-app switches, read only when the settings open. No email column (`mail: false`).
  const email = useEmailPreferences("/api/notifications/preferences");
  return (
    <Bell
      feed={{ list: "/api/notifications", rows: rowsOf }}
      toItem={toItem}
      onOpen={(item) => {
        if (item.meetingId) onOpenMeeting(item.meetingId);
      }}
      side={inRail ? "right" : "bottom"}
      align={inRail ? "start" : "end"}
      emptyHint="A notetaker that cannot get in, meetings shared with you, and notes as they are written land here."
      email={email}
      desktop={{
        toNotice: (n) => {
          const said = sentenceOf(n);
          return { title: said.title, body: said.body, tag: `arctic-${n.id}` };
        },
        onOpen: (n) => {
          if (n.meetingId) onOpenMeeting(n.meetingId);
        },
      }}
    />
  );
}
