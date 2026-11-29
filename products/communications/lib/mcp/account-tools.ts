import { BUG_KINDS, BUG_SEVERITIES } from "@codefox/shared/contracts/events";
import { relayBugReport } from "@codefox/shared/contracts/bug-report";
import { orgIdForDomain } from "@codefox/shared/tenancy";
import { z } from "zod/v3";
import type { StaffUser } from "@/lib/auth/types";
import { bugReportDestination, config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { changePreferences, preferencesFor } from "@/lib/domain/notification-preferences";
import { clearNotifications, listNotifications, markNotificationsRead } from "@/lib/domain/notifications";
import { emailAvailable } from "@/lib/email/transport";
import { AppError } from "@/lib/errors";
import { emptyInputSchema, notificationIdsToolInputSchema, notificationPreferencesToolInputSchema } from "@/lib/http/schemas";
import { readAnnotations, writeAnnotations, run as read, runOutside, type ToolRegistrar } from "./shared";

// The operator's own surface, as opposed to the workspace's: the suite's bug-report button, and the bell (its feed,
// marking and clearing it, and its settings), because the rule is the rule: what a person can do on a screen, they
// can do over MCP. The bell's tools act on the caller's own rows only, as its routes (`app/api/notifications/*`) do:
// none takes a user id.
//
// It is the same relay the browser dialog uses (`app/api/bug-report/route.ts`), so the signing, the intake path
// and the idempotency key are the shared contract's and not a second implementation. Two differences, both
// because the caller is not a browser:
//
//  - **No screenshots.** The dialog's come from a canvas capture; an agent has no canvas, and base64 images as
//    tool arguments would spend a caller's context on bytes the intake can already live without.
//  - **`capturedAt` is stamped here.** For the dialog it is when the person pressed the button, which is earlier
//    than the post. For a tool the call *is* the capture, so taking it as an argument would only let a caller
//    file a report dated whenever it liked.
//
// `reporter` and `source` are stamped from the session the same way the route stamps them — never read from the
// arguments — so a report cannot be filed under somebody else's name or against another product.

const bugReportToolInputSchema = z.object({
  kind: z.enum(BUG_KINDS),
  severity: z.enum(BUG_SEVERITIES),
  description: z.string().min(10).max(5000),
  pageUrl: z.string().max(2000).optional(),
  route: z.string().max(300).optional(),
}).strict();

export function registerAccountTools(server: ToolRegistrar, db: Database, actor: StaffUser): void {
  // A notification's text names a visitor and their subject, so the feed carries the untrusted note.
  server.registerTool("list_notifications", {
    description: "List your own notifications, as the bell shows them: the 50 newest of the last 30 days, each with its kind (a new conversation, a visitor writing again, an assignment to you, an @mention in a note, the agent handing over), the conversation, its subject and inbox, who acted, the text, and when it was read (null while unread). Use mark_notifications_read or clear_notifications with the IDs. Visible to staff.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => runOutside(async () => ({ notifications: await listNotifications(db, actor) })));

  server.registerTool("mark_notifications_read", {
    description: "Mark your own notifications read, as opening the bell does: the `ids` given, or every one of them when `ids` is omitted. Another person's IDs match nothing. Answers with how many were marked. Visible to staff.",
    inputSchema: notificationIdsToolInputSchema,
    annotations: writeAnnotations({ idempotent: true }),
  }, async ({ ids }) => read(async () => ({ marked: await markNotificationsRead(db, actor, ids) })));

  server.registerTool("clear_notifications", {
    description: "Clear your own notifications from the bell, as its Clear does: the `ids` given, or every one of them when `ids` is omitted. A cleared notification is gone from the feed for good; the conversations it pointed at are untouched. Another person's IDs match nothing. Answers with how many were cleared. Visible to staff.",
    inputSchema: notificationIdsToolInputSchema,
    annotations: writeAnnotations({ destructive: true, idempotent: true }),
  }, async ({ ids }) => read(async () => ({ cleared: await clearNotifications(db, actor, ids) })));

  server.registerTool("get_notification_preferences", {
    description: "Get your own notification settings, as the bell's settings dialog shows them: per topic, whether it reaches your feed and whether it is emailed at once, the choices each topic offers, and whether this server can send email at all. Use set_notification_preferences to change them. Visible to staff.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(() => preferencesFor(db, actor.id, emailAvailable())));

  server.registerTool("set_notification_preferences", {
    description: "Change your own notification settings, as the bell's settings dialog does: `choices` sets a topic's email to 'now' or 'off', `inbox` turns a topic's feed on or off, by the topic IDs get_notification_preferences names. Topics left out keep their setting. A topic or choice it does not offer is refused. Answers with the settings as they now stand. Visible to staff.",
    inputSchema: notificationPreferencesToolInputSchema,
    annotations: writeAnnotations({ idempotent: true }),
  }, async (input) => read(() => changePreferences(db, actor.id, input, emailAvailable())));

  server.registerTool("report_bug", {
    description: "File a bug or a feature request against Culpeo, exactly as the rail's Report a bug dialog does: `kind` ('bug' or 'feature'), `severity` ('low', 'medium', 'high' or 'critical'), a `description` of at least ten characters, and optionally the `pageUrl` or `route` it concerns. Answers with the reference the intake assigned and whether it collapsed into an existing report. The reporter is the current operator and cannot be set. Refused when this instance has no bug-report destination configured. Visible to staff.",
    inputSchema: bugReportToolInputSchema,
    // openWorld: it leaves this instance for the Codefox intake. Not idempotent — each call is a new report id,
    // so two calls are two reports, which is what a caller repeating itself should be told to expect.
    annotations: writeAnnotations({ openWorld: true }),
  }, async ({ kind, severity, description, pageUrl, route }) => read(async () => {
    const destination = bugReportDestination();
    // The rail hides the button where this is null; a tool has no button to hide, so it says so instead.
    if (!destination) {
      throw new AppError("bug_reporting_not_configured", 503, "Bug reports are not set up on this server, so nothing was sent.");
    }
    const result = await relayBugReport({
      body: {
        kind,
        severity,
        description,
        context: { pageUrl: pageUrl ?? null, route: route ?? null, capturedAt: new Date().toISOString() },
      },
      destination,
      source: "communications",
      orgId: orgIdForDomain(new URL(config().BASE_URL).hostname),
      reporter: { email: actor.email, name: actor.name },
    });
    if (result.status !== 200) {
      throw new AppError(
        String(result.body.error ?? "bug_report_failed"),
        result.status,
        result.status === 502
          ? "The report could not be delivered to the Codefox intake. Nothing was filed; try again."
          : "The report was refused by the intake.",
      );
    }
    return result.body;
  }));
}
