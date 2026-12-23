import { backstageOpen, env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { enqueueJob } from "@/lib/jobs/service";

/**
 * For scripts/smoke.sh. Only with EMAIL_BACKEND=none, where the transport suppresses the send, so nothing
 * leaves the box.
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
