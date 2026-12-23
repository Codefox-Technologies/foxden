import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { policyPut, putRecordingPolicy, recordingPolicy } from "@/lib/admin/recording-policy";
import { db } from "@/lib/db/client";
import { recordingCapture } from "@/lib/recording/capture";
import { readBackupStamps } from "@/lib/recording/backup-stamps";
import { env } from "@/lib/config/env";

export const dynamic = "force-dynamic";

/**
 * `capture` is what the instance actually records under this policy, so the screen never says "Recording on" while nothing
 * could be.
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json({ ...await recordingPolicy(db, tenantId), capture: await recordingCapture(db, tenantId), copies: await copies() });
}

async function copies() {
  const e = env();
  return { providerKeeps: e.CAPE_PROVIDER_RECORDING_DELETE === "off", offBox: (await readBackupStamps(e.STORAGE_DIR)).recordings !== null };
}

export async function PUT(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, policyPut);
  if (body instanceof Response) return body;
  const saved = await putRecordingPolicy({ userId: user.id, req }, tenantId, body);
  return json({ ...saved, capture: await recordingCapture(db, tenantId), copies: await copies() });
}
