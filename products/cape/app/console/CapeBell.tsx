"use client";

import { useRouter } from "next/navigation";
import { NotificationBell as Bell, type NotificationItem } from "@/packages/brand/react/Notifications";
import { useEmailPreferences } from "@/packages/brand/react/use-email-preferences";
import { Icon } from "@/packages/brand/react/icons";
import { bellWords, type BellRow } from "./notification-words";

/**
 * Cape's bell (CC-31): the suite's `NotificationBell` over Cape's own feed (`/api/notifications`, migration 0090), as
 * Corsac, Pampas and Culpeo wear it. The trigger, popover, 30 s poll and the read and clear mutations are the
 * library's; what stays here is how a row reads (`notification-words.ts`) and where it goes. Its settings button opens
 * the suite's notification settings over /api/notifications/email (migration 0092: the worklist, callbacks, alerts,
 * each in the feed or not; Cape sends no email), which carries the Desktop row too.
 */
type Item = NotificationItem & { href: string };

function toItem(row: BellRow): Item {
  const said = bellWords(row);
  return { id: row.id, createdAt: row.createdAt, readAt: row.readAt, href: said.href, title: said.title, label: said.title, body: said.body,
    actor: row.kind === "callback_given" && row.actorName ? { name: row.actorName } : null, icon: <Icon name={said.icon} size={14} />, tone: said.tone };
}

/** The rows off the wire: `{ unread, data }`. Module scope, so the feed keeps one reader. */
const rowsOf = (body: unknown): BellRow[] => (body as { data: BellRow[] }).data;

/** In the rail (desktop) the panel flies out to the bell's right; in the phone bar it drops below. */
export default function CapeBell({ placement = "bar" }: { placement?: "rail" | "bar" }) {
  const router = useRouter();
  const inRail = placement === "rail";
  const email = useEmailPreferences("/api/notifications/email");
  return <Bell feed={{ list: "/api/notifications", rows: rowsOf }}
    // The feed ticks in a hidden tab too, since that is the tab a notice is for. The browser's own toast for a row that arrives while it is hidden: the same sentence and
    // body the panel draws (`bellWords`), the same routing its open takes.
    desktop={{
      toNotice: (row) => { const said = bellWords(row); return { title: said.title, body: said.body ?? undefined, tag: `cape-${row.id}` }; },
      onOpen: (row) => router.push(bellWords(row).href),
    }}
    toItem={toItem} onOpen={item => router.push(item.href)} email={email}
    side={inRail ? "right" : "bottom"} align={inRail ? "start" : "end"} triggerClassName={`cape-bell ${inRail ? "fx-rail-icon-btn" : "fx-menu-btn"}`}
    emptyHint="Voicemails and missed calls on the worklist, callbacks falling due or given to you, and alerts for leads land here." />;
}
