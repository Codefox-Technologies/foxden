import { z } from "zod/v3";
import { bugReportSubmissionSchema } from "@codefox/shared/contracts/bug-report";
import { BUG_KINDS, BUG_SEVERITIES } from "@codefox/shared/contracts/events.ts";
import * as bugReport from "@/app/api/bug-report/route";
import * as me from "@/app/api/me/route";
import * as today from "@/app/api/agent/today/route";
import * as notifications from "@/app/api/notifications/route";
import * as notificationChoices from "@/app/api/notifications/email/route";
import * as notificationsRead from "@/app/api/notifications/read/route";
import { TOPICS } from "@/lib/notifications/topics";
import { DESTROY, READ, SET, WRITE, tool } from "./define";

const notificationIds = z.array(z.string().min(1).max(64)).max(500).optional().describe("Notice ids from list_my_notifications; left out, every one of yours.");
const jsonBody = (body: unknown) => ({ body: JSON.stringify(body), headers: { "content-type": "application/json" } });

// The route's own body put a nested `context` (required) and a `screenshots` list in the tool's schema, so the
// palette drew Report a problem as one raw JSON box. The person's half is now flat (what happened, the steps, kind and
// severity with the dialog's defaults); `context` and `screenshots` stay, optional, for clients that cached them
// (mcp-contract.json), and `context` is stamped here when left out, as Culpeo's report_bug stamps it. The two are listed
// from the route's own schema through `body` (shared's zod is another copy, so it cannot sit in this file's z.object);
// `raw` builds the request, so the body is the route's shape whatever was sent.
const legacy = bugReportSubmissionSchema.pick({ context: true, screenshots: true }).partial();
const reportProblemInput = z.object({
  description: z.string().min(10).max(5000).describe("What happened, in a sentence or two (at least 10 characters)."),
  steps: z.string().max(2000).optional().describe("Optional: what you did just before it happened."),
  kind: z.enum(BUG_KINDS).optional().describe("Optional: 'bug' for something broken, 'feature' for something missing. Default bug."),
  severity: z.enum(BUG_SEVERITIES).optional().describe("Optional: how much it gets in the way. Default medium."),
});

export function reportProblemBody(args: Record<string, unknown>): { body: string; headers: Record<string, string> } {
  const { steps, kind, severity, context, description, ...rest } = args;
  const text = typeof steps === "string" && steps.trim() ? `${String(description ?? "")}\n\nSteps:\n${steps.trim()}` : description;
  return { headers: { "content-type": "application/json" }, body: JSON.stringify({ ...rest, kind: kind ?? "bug", severity: severity ?? "medium",
    description: text, context: context ?? { capturedAt: new Date().toISOString() } }) };
}

/** You: who the key acts as, your own day, and the Report a problem button every page carries. */
export const meTools = [
  tool({ name: "whoami", title: "Who am I", screen: "/console", route: me, method: "GET", path: "/api/me", hints: READ,
    description: "The Cape user this key acts as: id, email, name and role (agent, lead or manager). Every other tool acts as this person, with exactly what their Cape screens allow. Call it first." }),
  tool({ name: "get_my_day", title: "My day", screen: "/console", route: today, method: "GET", path: "/api/agent/today", hints: READ,
    description: "Your own calls, talk time and callbacks cleared since local midnight (the console's Today strip). Always your day, never anyone else's." }),
  tool({ name: "report_problem", title: "Report a problem", screen: "/console", route: bugReport, method: "POST", path: "/api/bug-report",
    hints: { ...WRITE, openWorld: true }, body: legacy, deprecated: ["context", "screenshots"], raw: { schema: reportProblemInput, build: reportProblemBody },
    description: "Send a problem report to Codefox, as Report a problem does: a description of what went wrong (at least 10 characters), optionally the steps that led to it, and a kind ('bug' or 'feature', default bug) and severity (default medium). context and screenshots are optional and stamped for you when left out. It leaves Cape for Codefox's intake." }),
  // The bell every page carries, and its notification settings.
  tool({ name: "list_my_notifications", title: "My notifications", screen: "/console", route: notifications, method: "GET", path: "/api/notifications", hints: READ,
    description: "Your own bell: the last 50 notices of the last 30 days (a voicemail or missed call on the worklist, a callback due or given to you, an alert, a list finished or failed, power dialling paused, your console taken offline), newest first, with how many are unread. Always yours, never anyone else's." }),
  tool({ name: "mark_my_notifications_read", title: "Mark notifications read", screen: "/console", route: notificationsRead, method: "POST", path: "/api/notifications/read", hints: SET,
    raw: { schema: z.object({ ids: notificationIds }), build: a => jsonBody(a.ids ? { ids: a.ids } : {}) },
    description: "Mark notices in your own bell read: the ids from list_my_notifications, or every one when ids is left out. Another person's ids change nothing." }),
  tool({ name: "clear_my_notifications", title: "Clear notifications", screen: "/console", route: notifications, method: "DELETE", path: "/api/notifications", hints: DESTROY, confirm: "scope",
    raw: { schema: z.object({ scope: z.enum(["listed", "all"]).describe("listed: only the ids given; all: the whole bell, as its Clear all does."), ids: notificationIds }),
      build: a => jsonBody(a.scope === "all" ? {} : { ids: Array.isArray(a.ids) ? a.ids : [] }) },
    description: "Remove notices from your own bell for good: the ids from list_my_notifications (scope listed), or all of them (scope all). Another person's ids change nothing." }),
  tool({ name: "get_notification_choices", title: "My notification choices", screen: "/console", route: notificationChoices, method: "GET", path: "/api/notifications/email", hints: READ,
    description: "Your own notification settings: for each topic (the worklist, callbacks, alerts, your lists, the dialer), whether it reaches your bell. Cape sends no email, so there is no email choice." }),
  tool({ name: "set_notification_choices", title: "Set my notification choices", screen: "/console", route: notificationChoices, method: "PATCH", path: "/api/notifications/email", hints: SET,
    body: z.object({ inbox: z.object(Object.fromEntries(TOPICS.map(t => [t.id, z.boolean().optional().describe(`${t.label}: ${t.hint}`)]))).strict()
      .describe("Topic to true (reaches your bell) or false (does not). Topics left out stay as they are.") }).strict(),
    description: "Choose which topics reach your own bell, as the bell's notification settings do; answers your choices as they now stand." }),
];
