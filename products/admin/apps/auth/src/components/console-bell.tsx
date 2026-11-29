"use client";

import { useRouter } from "next/navigation";
import { NotificationBell, type NotificationItem, type NotificationTone } from "@brand/react/Notifications";
import { useEmailPreferences } from "@brand/react/use-email-preferences";
import { Icon, type IconName } from "@brand/react/icons";

/**
 * The console's bell: the suite's `NotificationBell` over Admin's own feed (`/api/notifications`, migration 0043), as
 * Corsac, Pampas and Cape wear it. The trigger, popover, 30 s poll, read and clear, the settings modal (in the bell
 * or not, per topic; Admin sends no notification mail) with its Desktop row, and the palette's notification
 * commands are the library's. What stays here is how a row reads and where it goes. Mounted only in the rail head
 * and the phone bar (`console-nav.tsx`).
 */
export interface BellRow {
  id: string;
  topic: string;
  kind: string;
  title: string;
  body: string | null;
  href: string | null;
  actorName: string | null;
  readAt: string | null;
  createdAt: string;
}

type Item = NotificationItem & { href: string | null };

const TOPIC_LOOK: Record<string, { icon: IconName; tone: NotificationTone }> = {
  access: { icon: "user-plus", tone: "accent" },
  health: { icon: "activity", tone: "warning" },
  ai: { icon: "sparkles", tone: "warning" },
  security: { icon: "shield", tone: "neutral" },
  delivery: { icon: "plug", tone: "danger" },
};

/** Only a console path is followed: the column's constraint says so too. */
export const consolePath = (href: string | null): string | null => (href && href.startsWith("/") && !href.startsWith("//") ? href : null);

export function toItem(row: BellRow): Item {
  const look = TOPIC_LOOK[row.topic];
  return {
    id: row.id,
    createdAt: row.createdAt,
    readAt: row.readAt,
    href: consolePath(row.href),
    title: row.title,
    label: row.title,
    body: row.body,
    actor: row.topic === "access" && row.actorName ? { name: row.actorName } : null,
    icon: look ? <Icon name={look.icon} size={14} /> : undefined,
    tone: look?.tone,
  };
}

/** The rows off the wire: `{ unread, data }`. Module scope, so the feed keeps one reader. */
const rowsOf = (body: unknown): BellRow[] => (body as { data: BellRow[] }).data;

/** In the rail the panel flies out to the bell's right; in the phone bar it drops below. */
export function ConsoleBell({ placement }: { placement: "rail" | "bar" }) {
  const router = useRouter();
  const inRail = placement === "rail";
  const email = useEmailPreferences("/api/notifications/preferences");
  const go = (href: string | null) => {
    if (href) router.push(href);
  };
  return (
    <NotificationBell
      feed={{ list: "/api/notifications", rows: rowsOf }}
      // A hidden tab keeps polling, since that is the tab a notice is for: the same sentence the panel draws, the
      // same page its row opens.
      desktop={{
        toNotice: (row) => ({ title: row.title, body: row.body ?? undefined, tag: `admin-${row.id}` }),
        onOpen: (row) => go(consolePath(row.href)),
      }}
      toItem={toItem}
      onOpen={(item) => go(item.href)}
      email={email}
      side={inRail ? "right" : "bottom"}
      align={inRail ? "start" : "end"}
      triggerClassName={inRail ? "fx-rail-icon-btn" : "fx-menu-btn"}
      emptyHint="New people, products that stop answering, refused AI calls, new assistant connections and failing event deliveries land here."
    />
  );
}
