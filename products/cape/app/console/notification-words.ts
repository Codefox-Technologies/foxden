import type { NotificationKind } from "@/lib/db/schema/notifications";
import type { NotificationTone } from "@/packages/brand/react/notification-feed";
import { POWER_REASON_WORDS, type PowerReason } from "@/lib/campaigns/power";

/** One bell row off the wire (`GET /api/notifications`, lib/notifications/feed.ts). */
export type BellRow = { id: string; kind: NotificationKind; subject: string; count: number; actorName: string | null; title: string | null; detail: string | null;
  tone: "urgent" | "warning" | "info" | null; interactionId: string | null; readAt: string | null; createdAt: string };

const many = (n: number, one: string, more: string) => (n === 1 ? one : more.replace("#", String(n)));

/**
 * What a bell row says and where it goes (CC-31), kept apart from React so it is tested in Node. A counted row
 * ("3 new voicemails") says the count; an alert says what the lead's Alerts list says.
 */
export function bellWords(row: BellRow): { title: string; body: string | null; href: string; tone: NotificationTone; icon: "mail" | "phone-missed" | "calendar-clock" | "user-plus" | "triangle-alert"
  | "list-checks" | "file-x" | "hourglass" | "log-out" } {
  const n = row.count;
  switch (row.kind) {
    case "voicemail":
      return { title: many(n, "A new voicemail is on the worklist", "# new voicemails are on the worklist"), body: null, href: "/worklist", tone: "accent", icon: "mail" };
    case "missed":
      return { title: many(n, "A missed call is on the worklist", "# missed calls are on the worklist"), body: null, href: "/worklist", tone: "accent", icon: "phone-missed" };
    case "callback_due":
      return { title: many(n, "Your callback is due", "# of your callbacks are due"), body: null, href: "/worklist?tab=callbacks", tone: "warning", icon: "calendar-clock" };
    case "team_callback_due":
      return { title: many(n, "A team callback is due", "# team callbacks are due"), body: many(n, "Anyone on the team can call it.", "Anyone on the team can call them."), href: "/worklist?tab=callbacks", tone: "accent", icon: "calendar-clock" };
    case "callback_given":
      return { title: `${row.actorName ?? "A lead"} ${many(n, "gave you a callback", "gave you # callbacks")}`, body: null, href: "/worklist?tab=callbacks", tone: "accent", icon: "user-plus" };
    case "alert":
      return { title: row.title ?? "Alert", body: n > 1 ? `${row.detail ? `${row.detail} ` : ""}(${n} times)` : row.detail, href: "/lead",
        tone: row.tone === "urgent" ? "danger" : row.tone === "warning" ? "warning" : "neutral", icon: "triangle-alert" };
    case "list_ready":
      return { title: `“${row.title ?? "Your list"}” is ready to call`, body: "Its report shows every row it kept or set aside.", href: "/admin/lists", tone: "success", icon: "list-checks" };
    case "list_failed":
      return { title: `“${row.title ?? "Your list"}” couldn’t be imported`, body: row.detail, href: "/admin/lists", tone: "danger", icon: "file-x" };
    case "power_paused":
      return { title: many(n, "Power dialling paused", "Power dialling paused # times"), body: POWER_REASON_WORDS[row.subject as PowerReason] ?? null, href: "/worklist",
        tone: "warning", icon: "hourglass" };
    case "taken_offline":
      return { title: `${row.actorName ?? "A lead"} took you offline`, body: row.detail, href: "/console", tone: "warning", icon: "log-out" };
  }
}
