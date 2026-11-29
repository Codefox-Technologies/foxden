"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Icon, type IconName } from "@brand/react/icons";
import {
  NotificationBell as Bell,
  type NotificationItem,
  type NotificationTone,
  type NotificationView,
} from "@brand/react/Notifications";
import { useEmailPreferences } from "@brand/react/use-email-preferences";
import type { FeedRow, NoticeKind } from "@/modules/notifications/feed";

/**
 * Fennec's bell: the suite's `NotificationBell`
 * (`packages/brand/react/Notifications.tsx`) over Fennec's feed, the same
 * composition Corsac, Pampas and Culpeo wear. The trigger, the panel, the 30s
 * poll and the mark-read and clear mutations are the library's; what is
 * Fennec's is how a row looks and where it goes.
 *
 * A row is a notice Fennec also sent as a push (a new lead, a task coming
 * due, a missed call, an opened document), so a person with pushes off still
 * hears of it. Opening the panel marks nothing read: a row is read when it is
 * opened or ticked, or with Mark all read.
 *
 * Its settings button opens the suite's notification settings over
 * /api/notifications/preferences: per topic, in the bell and by email (the
 * email column only where the instance can send mail), and the browser's own
 * notices for a row that arrives while the tab is hidden. The feed keeps
 * polling in a hidden tab for that reason: a feed that stopped there (the old
 * `whileVisible`) could never see the arrival.
 */

type Item = NotificationItem & { href: string | null; kind: NoticeKind };

const KINDS: Record<NoticeKind, { icon: IconName; tone: NotificationTone }> = {
  lead: { icon: "inbox", tone: "accent" },
  deal: { icon: "kanban", tone: "accent" },
  task: { icon: "square-check", tone: "neutral" },
  partner: { icon: "handshake", tone: "accent" },
  acquisition: { icon: "radar", tone: "neutral" },
  attention: { icon: "triangle-alert", tone: "warning" },
  other: { icon: "bell", tone: "neutral" },
};

function toItem(n: FeedRow): Item {
  const kind = KINDS[n.kind];
  return {
    id: n.id,
    createdAt: n.createdAt,
    readAt: n.readAt,
    href: n.href,
    kind: n.kind,
    title: <strong>{n.title}</strong>,
    label: n.body ? `${n.title}. ${n.body}` : n.title,
    body: n.body,
    actor: null,
    icon: <Icon name={kind.icon} size={14} />,
    tone: kind.tone,
  };
}

/** The feed's rows off the wire: `{ data }`, as `/api/notifications` sends them. */
function rowsOf(body: unknown): FeedRow[] {
  return (body as { data: FeedRow[] }).data;
}

/**
 * In the rail's head (desktop) the panel flies out to the bell's right; in the
 * phone bar it drops below, right-aligned. The panel is the suite's Popover,
 * in the top layer, so the rail's `overflow` does not clip it.
 */
export function FennecBell({ placement = "bar" }: { placement?: "rail" | "bar" }) {
  const router = useRouter();
  const t = useTranslations("nav.bell");
  const inRail = placement === "rail";
  // Per-topic choices (in the bell, and email at once or off), read only when the settings open.
  const email = useEmailPreferences("/api/notifications/preferences");
  const open = (n: { href: string | null }) => {
    if (n.href) router.push(n.href);
  };
  const needsYou: NotificationView<Item> = { id: "attention", label: t("needsYou"), match: (n) => n.kind === "attention" };
  return (
    <Bell
      feed={{ list: "/api/notifications", rows: rowsOf }}
      toItem={toItem}
      onOpen={open}
      email={email}
      // The browser's own notice for a row that arrives unread while the tab is hidden: the row's own words, opening what the row opens.
      desktop={{ toNotice: (n) => ({ title: n.title, body: n.body ?? undefined, tag: `fennec-${n.id}` }), onOpen: open }}
      side={inRail ? "right" : "bottom"}
      align={inRail ? "start" : "end"}
      triggerClassName={`relative ${inRail ? "fx-rail-icon-btn" : "fx-menu-btn"}`}
      views={[needsYou]}
      emptyHint={t("empty")}
    />
  );
}
