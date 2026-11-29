"use client";

import { useRouter } from "next/navigation";
import { AtSign, Bot, MessageCirclePlus, MessageCircleReply, UserPlus, type LucideIcon } from "lucide-react";
import { NotificationBell as Bell, type NotificationItem, type NotificationTone } from "@/packages/brand/react/Notifications";
import { useEmailPreferences } from "@/packages/brand/react/use-email-preferences";
import type { NotificationRow } from "@/lib/domain/notifications";
import { NOTIFICATION_VERBS, type NotificationKind } from "@/lib/domain/notification-words";

/**
 * The staff bell (migration 0033): the suite's `NotificationBell` over Culpeo's feed, as Corsac and Pampas wear it.
 * The trigger, popover, 30s poll and the read and clear mutations are the library's; what stays here is how a row
 * reads and where it goes. The rows are written by lib/domain/notifications.ts, in each event's own transaction.
 */

type Item = NotificationItem & { conversationId: string | null };

const KINDS: Record<NotificationKind, { icon: LucideIcon; tone: NotificationTone }> = {
  conversation_new: { icon: MessageCirclePlus, tone: "accent" },
  conversation_assigned: { icon: UserPlus, tone: "accent" },
  // Somebody has to pick this up.
  agent_handoff: { icon: Bot, tone: "warning" },
  visitor_replied: { icon: MessageCircleReply, tone: "accent" },
  note_mention: { icon: AtSign, tone: "neutral" },
};

/** A feed row as the panel draws it: who did what, on which conversation, in which inbox. */
export function toItem(row: NotificationRow): Item {
  const kind = KINDS[row.kind];
  const Icon = kind?.icon;
  const verb = NOTIFICATION_VERBS[row.kind];
  return {
    id: row.id,
    createdAt: row.createdAt,
    readAt: row.readAt,
    conversationId: row.conversationId,
    title: row.actorName && verb ? <><strong>{row.actorName}</strong> {verb}</> : row.text,
    label: row.text,
    body: row.subject,
    context: row.inboxName,
    // The agent's handoff is the conversation's own news: its icon stands alone.
    actor: row.actorName && row.kind !== "agent_handoff" ? { name: row.actorName } : null,
    icon: Icon ? <Icon size={14} aria-hidden /> : undefined,
    tone: kind?.tone,
  };
}

/** The rows off the wire: Culpeo's `{ data }` envelope. Module scope, so the feed keeps one reader. */
const rowsOf = (body: unknown): NotificationRow[] => (body as { data: NotificationRow[] }).data;

/** In the rail (desktop) the panel flies out to the bell's right; in the phone bar it drops below. The feed sends
 * `X-Communications-User`, which the read and clear routes require, as every staff write does. */
export function NotificationBell({ userId, placement = "bar" }: { userId: string; placement?: "rail" | "bar" }) {
  const router = useRouter();
  const inRail = placement === "rail";
  // The settings modal (migration 0034): per topic, the feed on or off and email at once or not at all.
  const email = useEmailPreferences("/api/notifications/preferences", { "X-Communications-User": userId });
  const open = (conversationId: string | null) => {
    if (conversationId) router.push(`/inbox?conversation=${encodeURIComponent(conversationId)}`);
  };
  return (
    <Bell
      feed={{ list: "/api/notifications", rows: rowsOf, headers: { "X-Communications-User": userId } }}
      email={email}
      toItem={toItem}
      onOpen={(item) => open(item.conversationId)}
      // A Chrome notice for a row that arrives while the tab is hidden. The bell is drawn twice (rail and phone bar),
      // so the tag is the row's: the second instance's notice replaces the first rather than stacking.
      desktop={{
        toNotice: (row) => ({
          title: row.text,
          body: [row.subject, row.inboxName].filter(Boolean).join(" · ") || undefined,
          tag: `culpeo-${row.id}`,
        }),
        onOpen: (row) => open(row.conversationId),
      }}
      side={inRail ? "right" : "bottom"}
      align={inRail ? "start" : "end"}
      triggerClassName={inRail ? "fx-rail-icon-btn" : "fx-menu-btn"}
      emptyHint="New conversations, assignments, handoffs from the agent, replies on yours and mentions in notes land here."
    />
  );
}
