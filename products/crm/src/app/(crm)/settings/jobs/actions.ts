"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { writeAudit } from "@/modules/activities/service";
import { retryJob } from "@/modules/jobs/service";

export async function retryJobAction(formData: FormData): Promise<void> {
  const owner = await requireAdmin();
  const jobId = String(formData.get("jobId") ?? "");
  await db.transaction(async (tx) => {
    const job = await retryJob(tx, jobId);
    await writeAudit(tx, {
      actorUserId: owner.id,
      // Kept as-is now that any kind can be retried: renaming it would split
      // this event across two action names in an append-only log. The row's
      // `kind` says which job it actually was.
      action: "pulse.job_retried",
      entityType: "job",
      entityId: job.id,
      after: {
        kind: job.kind,
        eventId: typeof job.payload.eventId === "string" ? job.payload.eventId : null,
      },
    });
  });
  revalidatePath("/settings/jobs");
}
