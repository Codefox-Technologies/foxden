import { backstageOpen, env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { enqueueJob } from "@/lib/jobs/service";

/**
 * Dev-only smoke-job endpoint for scripts/smoke.sh: enqueues an
 * `email.send` job so the worker draining it (healthz `jobs` → 0) proves
 * the full migrate → app → outbox → worker cycle. Guarded to
 * EMAIL_BACKEND=none deployments (tests/smoke), where the transport
 * suppresses the send — nothing ever leaves the box.
 */
export async function POST() {
  if (!backstageOpen(env())) return new Response(null, { status: 404 });
  const id = await enqueueJob(db, "email.send", {
    to: "smoke@localhost",
    subject: "smoke",
    html: "<p>s</p>",
    text: "s",
    emailType: "smoke",
  });
  return Response.json({ ok: true, id });
}
