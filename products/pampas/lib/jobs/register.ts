import { runPeopleSync } from "@/lib/access/people-from-admin";
import { getObject } from "@/lib/storage";
import { type MailMessage, sendMail } from "@/lib/email/transport";
import { runDelivery } from "@/lib/destinations/deliver";
import { runDigestSweep } from "@/lib/destinations/digest";
import { runCsvExport, type ExportListFilter } from "@/lib/exports/run";
import { processImage } from "@/lib/files/process";
import { runReminderSweep } from "@/lib/recipients/reminders";
import { runRetentionSweep } from "@/lib/retention/sweep";
import { purgeTestResponses } from "./maintenance";
import { registerHandler } from "./handlers";

/**
 * Registers every job handler this product knows about. Called once by
 * the worker at boot (never at import time — unit isolation). This is the
 * single registration point — the worker entrypoint just calls this, so
 * every job kind's handler wiring lives here rather than being scattered
 * across the worker's startup code.
 *
 * `email.send` is adapted from Corsac's `lib/email/send-job.ts` with the
 * audit/evidence writes and document-id suppression gates (bounce list,
 * test-mode) trimmed out — Pampas doesn't have those tables yet.
 * `delivery.run` (destination fan-out) runs `runDelivery`, telling it when
 * the job's attempts budget is spent so the delivery deads alongside the
 * job (ruling 6). `export.csv` runs `runCsvExport` directly.
 */
export function registerAllHandlers(): void {
  registerHandler("email.send", async (payload, _job) => {
    const msg = payload as unknown as MailMessage;

    if (msg.attachmentKeys) {
      // Jsonb payloads carry object refs, never bytes — resolve them here.
      msg.attachments = await Promise.all(
        msg.attachmentKeys.map(async (a) => ({
          filename: a.filename,
          content: await getObject(a.fileKey),
        })),
      );
    }
    await sendMail(msg);
  });
  registerHandler("delivery.run", async (payload, job) => runDelivery(String(payload.deliveryId), { finalAttempt: job.attempts >= job.maxAttempts }));
  registerHandler("export.csv", async (payload) => runCsvExport(String(payload.exportId), (payload.list as ExportListFilter | null | undefined) ?? null));
  registerHandler("maintenance.purge_test", async (_payload, job) => {
    await purgeTestResponses(job.id);
  });
  registerHandler("maintenance.retention", async (_payload, job) => {
    await runRetentionSweep(job.id);
  });
  registerHandler("reminder.sweep", async (_payload, job) => {
    await runReminderSweep(job.id);
  });
  registerHandler("digest.sweep", async (_payload, job) => {
    await runDigestSweep(job.id);
  });
  // Codefox Admin manages people (PEOPLE_MANAGED_BY=admin): the role it grants
  // reaches users.role here every five minutes, as well as at the next sign-in.
  registerHandler("people.sync_from_admin", async (_payload, job) => {
    await runPeopleSync(job.id);
  });
  registerHandler("file.process", async (payload) => processImage(String(payload.fileId)));
}
