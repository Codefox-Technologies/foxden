import { computeJob } from "@/lib/core/computed/compute";
import { expandConversionHistory } from "@/lib/changesets/conversion/convert";
import { deliverNotifications, type DeliverPayload } from "@/lib/core/card/notify";
import { runExport } from "@/lib/io/export-jobs";
import { runImport } from "@/lib/io/import";
import { runBulkJob } from "@/lib/ui/bulk";
import { withReadSnapshot } from "@/lib/db/tx";
import { renderDocumentNow, renderRefused } from "@/lib/documents/render";
import { isDomainError } from "@/lib/core/errors";
import { actingActor, actingFrom } from "./acting";
import { registerHandler } from "./handlers";
import "./purge"; // defines the recurring jobs.purge
import "./digests"; // defines the recurring digest.run
import { peopleAdminUrl } from "@/lib/config/env";
import { syncPeopleFromAdmin } from "@/lib/people/from-admin";
import { defineRecurring, registerRecurringHandlers } from "./recurring";
import { runDispatchJob } from "@/lib/automations/engine/dispatch";
import { runNodeJob } from "@/lib/automations/engine/run";
import { runMatchJob, runWaitDueJob, runWaitTimeoutJob } from "@/lib/automations/engine/waits"; // also defines the recurring automation.sweep
import { fireSlaTimer, tellSla, type SlaTell, type TimerPayload } from "@/lib/core/sla/clock";
import "@/lib/core/recurrence/tick"; // Defines the recurring calendar.tick
import { adapterFor, registerEffectAdapter } from "@/lib/automations/engine/adapters";
import { automationTimeWatches } from "@/lib/automations/engine/time-watches";
import { hasTimeWatchSource, setTimeWatchSource } from "@/lib/core/recurrence/time-triggers";
import { slaEffectAdapter } from "@/lib/core/sla/adapter";
import { renderDocumentAdapter } from "@/lib/documents/adapter";
import { RETIRED_JOBS } from "./service";
import "@/lib/scim/audit"; // 400-day SCIM audit retention
import type { EffectAdapter } from "@/lib/automations/contract";
import { runApprovalTimerJob } from "@/lib/core/approvals/jobs";
import { registerApprovalAdapter } from "@/lib/core/approvals/adapter";
import { runExternalApproverJob } from "@/lib/core/approvals/links";
import { registerEmailAdapters, runResendJob } from "@/lib/automations/adapters/email";
import { registerWebhookAdapter } from "@/lib/automations/adapters/webhook";
import "@/lib/inbound/events"; // defines the recurring inbound.purge
import "@/lib/public/retention"; // defines the recurring public.purge
import "@/lib/audit/retention"; // Defines the recurring security.purge
import "@/lib/ai/ledger"; // defines the recurring ai.purge
import { runAiColumnJob } from "@/lib/ai/columns/job";
import { rebuildJob } from "@/lib/portal/rebuild";
import { runPortalNotifyJob } from "@/lib/portal/notify";
import { registerAiStepAdapter } from "@/lib/ai/step/adapter";
import { runHeldEmailJob } from "@/lib/ai/step/drafts";
import { corsacConnection } from "@/lib/signatures/corsac";
import { SIGNATURE_SYNC_MS, syncSignatures } from "@/lib/signatures/requests";
import { fireReminder } from "@/lib/core/reminders/reminders";
import { runPushJob } from "@/lib/push/send";
import { sweepLateItems, LATE_EVERY_MS } from "@/lib/suite-events/late";
import { flushSuiteEvents, FLUSH_EVERY_MS } from "@/lib/suite-events/producer";
import { tellWork } from "@/lib/suite/work-door";
import { adminPeer, runSubscribeJob, SUBSCRIBE_EVERY_MS, SUBSCRIBE_JOB } from "@/lib/suite-events/subscribe";

/** Called by the worker at boot (never at import time) and by tests. Idempotent. */
export function registerAllHandlers(): void {
  registerHandler("notify.deliver", async (payload) => {
    await deliverNotifications(payload as unknown as DeliverPayload);
  });
  registerHandler("conversion.expand_history", async () => {
    await expandConversionHistory();
  });
  registerHandler("import.run", async (payload) => {
    // The requester as they are at the start of each batch: it re-checks the board and capability under its own lock.
    await runImport(() => withReadSnapshot((tx) => actingActor(tx, actingFrom(payload))), String(payload.importId));
  });
  registerHandler("export.run", async (payload) => {
    await runExport(String(payload.exportId));
  });
  registerHandler("bulk.run", runBulkJob);
  registerHandler("portal.rebuild", rebuildJob);
  registerHandler("portal.notify", async (payload) => { await runPortalNotifyJob(payload); });
  // On its own worker loop, so never behind a default batch.
  registerHandler("compute.recalc", computeJob);
  // On the `ai` queue's own loops: a slow model never delays a formula.
  registerHandler("ai.column", runAiColumnJob);
  registerHandler("automation.dispatch", runDispatchJob);
  registerHandler("automation.node", runNodeJob);
  registerHandler("automation.match", async (p) => { await runMatchJob(p); });
  registerHandler("automation.wait_due", runWaitDueJob);
  registerHandler("automation.wait_timeout", runWaitTimeoutJob);
  registerHandler("sla.tell", async (payload) => { await tellSla(payload as unknown as SlaTell); });
  registerHandler("sla.timer", async (payload) => {
    await fireSlaTimer(payload as unknown as TimerPayload);
  });
  // As them at RUN time (the worker is the only process that reaches the renderer).
  registerHandler("document.render", async (payload, job) => {
    const actor = await withReadSnapshot((tx) => actingActor(tx, actingFrom(payload)));
    try {
      // The job id is the effect id: a re-delivered job stores no second document.
      await renderDocumentNow(actor, { recordId: payload.recordId, templateId: payload.templateId }, `job:${job.id}`);
    } catch (e) {
      // Retrying can't help.
      if (isDomainError(e)) {
        console.warn(`[worker] document.render refused: ${e.code} ${e.message}`);
        return renderRefused(job.id, payload, e.message);
      }
      // The renderer being down is worth a retry; the last one tells whoever asked.
      if (job.attempts >= job.maxAttempts) await renderRefused(job.id, payload);
      throw e;
    }
  });
  registerHandler("approval.timer", runApprovalTimerJob);
  registerHandler("approval.external", runExternalApproverJob);
  registerApprovalAdapter();
  registerWebhookAdapter();
  registerEmailAdapters();
  registerHandler("email.resend", runResendJob);
  registerAiStepAdapter();
  registerHandler("ai.email_send", runHeldEmailJob);
  // One still queued from an earlier build finishes and does nothing.
  for (const kind of RETIRED_JOBS) registerHandler(kind, async () => {});
  if (peopleAdminUrl()) {
    defineRecurring({ kind: "people.sync", everyMs: 5 * 60_000, run: async () => { await syncPeopleFromAdmin(); } });
  } else {
    // Drain any outstanding tick after switching back to local management.
    registerHandler("people.sync", async () => {});
  }
  // Only while Admin is connected.
  if (adminPeer()) {
    defineRecurring({ kind: SUBSCRIBE_JOB, everyMs: SUBSCRIBE_EVERY_MS, run: async (payload) => { await runSubscribeJob(payload); } });
    defineRecurring({ kind: "suite.flush", everyMs: FLUSH_EVERY_MS, run: async () => { await flushSuiteEvents(); } });
    defineRecurring({ kind: "suite.late", everyMs: LATE_EVERY_MS, run: async () => { await sweepLateItems(); } });
  } else {
    // Drain what was queued before the connection to Admin was taken away.
    for (const kind of [SUBSCRIBE_JOB, "suite.flush", "suite.late"] as const) registerHandler(kind, async () => {});
  }
  registerHandler("work.tell", async (payload) => { await tellWork(String(payload.recordId)); });
  if (corsacConnection()) defineRecurring({ kind: "signature.sync", everyMs: SIGNATURE_SYNC_MS, run: async () => { await syncSignatures(); } });
  else registerHandler("signature.sync", async () => {});
  registerHandler("reminder.fire", async (payload) => { await fireReminder(payload); });
  registerHandler("push.send", async (payload) => { await runPushJob(payload); });
  registerRecurringHandlers();
  // Only where none is set, so a test's fake (fault injection) stays in place.
  for (const a of [slaEffectAdapter, renderDocumentAdapter] as unknown as EffectAdapter[]) if (!adapterFor(a.kinds[0])) registerEffectAdapter(a);
  if (!hasTimeWatchSource()) setTimeWatchSource(automationTimeWatches);
}
