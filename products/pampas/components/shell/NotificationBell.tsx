"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import {
  NotificationBell as Bell,
  type NotificationItem,
  type NotificationTone,
  type NotificationView,
} from "@/packages/brand/react/Notifications";
import { useEmailPreferences } from "@/packages/brand/react/use-email-preferences";
import { DESTINATION_WORDS } from "@/app/(admin)/forms/[id]/responses/response-words";
import type { FeedRow } from "@/lib/notifications/service";

/**
 * The admin shell's bell (migration 0017): the suite's bell
 * (`NotificationBell` in `packages/brand/react/Notifications.tsx`) over a
 * form's news, the same composition Corsac's wears. It sits where every den
 * product's bell does (`ProductRail`): the rail head on a desktop, the phone
 * bar below 900px.
 *
 * A row is one form's news, counted while unread: "12 new responses". It is
 * read when opened or ticked, or all at once from Mark all read. Its settings
 * button opens the suite's notification settings over
 * /api/notifications/preferences: per topic, in the bell and by email.
 */

type Item = NotificationItem & { href: string };

const EVENTS: Record<FeedRow["event"], { tone: NotificationTone; icon: IconName; section?: string }> = {
  "response.submitted": { tone: "accent", icon: "inbox" },
  "recipient.completed": { tone: "success", icon: "user-check" },
  "response.spam": { tone: "warning", icon: "shield-alert", section: "attention" },
  "delivery.failed": { tone: "danger", icon: "triangle-alert", section: "attention" },
  "form.full": { tone: "warning", icon: "lock", section: "attention" },
  "form.busy": { tone: "warning", icon: "gauge", section: "attention" },
};

const ATTENTION: NotificationView<Item> = { id: "attention", label: "Needs you", match: (n) => n.section === "attention" };

/** The sentence a row says, in markup and in plain text. */
export function sentence(n: FeedRow): { title: ReactNode; label: string } {
  const many = n.count > 1;
  switch (n.event) {
    case "response.submitted":
      return many
        ? { title: <><strong>{n.count} new responses</strong></>, label: `${n.count} new responses on ${n.formName}` }
        : { title: <><strong>New response</strong></>, label: `New response on ${n.formName}` };
    case "response.spam":
      return many
        ? { title: <><strong>{n.count} responses</strong> held as suspected spam</>, label: `${n.count} responses on ${n.formName} held as suspected spam` }
        : { title: <>A response was <strong>held as suspected spam</strong></>, label: `A response on ${n.formName} was held as suspected spam` };
    case "recipient.completed": {
      const who = n.actor ?? (many ? "Invited people" : "An invited person");
      const rest = many && n.actor ? ` and ${n.count - 1} more` : many ? ` (${n.count})` : "";
      return { title: <><strong>{who}</strong>{rest} completed the form</>, label: `${who}${rest} completed ${n.formName}` };
    }
    case "delivery.failed": {
      const kind = (n.detail && DESTINATION_WORDS[n.detail]) || "A destination";
      return many
        ? { title: <><strong>{kind}</strong> gave up on {n.count} deliveries</>, label: `${kind} gave up on ${n.count} deliveries for ${n.formName}` }
        : { title: <><strong>{kind}</strong> gave up on a delivery</>, label: `${kind} gave up on a delivery for ${n.formName}` };
    }
    case "form.full":
      return { title: <>The form <strong>reached its response limit</strong></>, label: `${n.formName} reached its response limit and stopped taking responses` };
    case "form.busy":
      return { title: <>Over 100 responses in an hour: <strong>captcha switched on</strong></>, label: `${n.formName} took over 100 responses in an hour and now asks for a captcha` };
  }
}

function toItem(n: FeedRow): Item {
  const kind = EVENTS[n.event];
  return {
    id: n.id,
    createdAt: n.createdAt,
    readAt: n.readAt,
    href: n.href,
    ...sentence(n),
    context: n.formName,
    actor: n.event === "recipient.completed" && n.actor ? { name: n.actor } : null,
    icon: kind ? <Icon name={kind.icon} size={14} /> : undefined,
    tone: kind?.tone,
    section: kind?.section,
  };
}

/** The feed's rows off the wire: `{ data }`, as Corsac's. Module scope, so the feed's store keeps one reader. */
const rowsOf = (body: unknown): FeedRow[] => (body as { data: FeedRow[] }).data;

/** In the rail (desktop) the panel flies out to the bell's right; in the phone bar it drops below. */
export function NotificationBell({ placement = "bar" }: { placement?: "rail" | "bar" }) {
  const router = useRouter();
  const inRail = placement === "rail";
  const email = useEmailPreferences("/api/notifications/preferences");
  return (
    <Bell
      feed={{ list: "/api/notifications", rows: rowsOf }}
      // The browser's own toast for a row that arrives unread while the person is not looking:
      // the same sentence the panel draws (`sentence`), the same routing its open takes.
      desktop={{
        toNotice: (row) => ({ title: sentence(row).label, tag: `pampas-${row.id}` }),
        onOpen: (row) => router.push(row.href),
      }}
      toItem={toItem}
      onOpen={(n) => router.push(n.href)}
      side={inRail ? "right" : "bottom"}
      align={inRail ? "start" : "end"}
      triggerClassName={inRail ? "fx-rail-icon-btn" : "fx-menu-btn"}
      views={[ATTENTION]}
      emptyHint="New responses, spam holds, completed invitations, full forms and failed deliveries land here."
      email={email}
    />
  );
}
