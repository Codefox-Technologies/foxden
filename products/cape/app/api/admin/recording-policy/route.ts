import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { policyPut, putRecordingPolicy, recordingPolicy } from "@/lib/admin/recording-policy";
import { db } from "@/lib/db/client";
import { recordingCapture } from "@/lib/recording/capture";
import { readBackupStamps } from "@/lib/recording/backup-stamps";
import { env } from "@/lib/config/env";

export const dynamic = "force-dynamic";

/**
 * Settings → Recording. Admin only.
 *   GET → RecordingPolicy & { capture: RecordingCapture }
 *   PUT { recordCalls, retentionDays, pauseLimitSeconds?, notice?, noticeText? } → the same
 * `capture` is what the instance actually records (0079): which directions its driver's profile is proven for, under
 * this policy, and the notice an inbound caller hears — so the screen never says "Recording on" while nothing could be.
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json({ ...await recordingPolicy(db, tenantId), capture: await recordingCapture(db, tenantId), copies: await copies() });
}

/**
 * The copies retention does not reach, so the screen says so instead of promising a deletion: the provider's own while
 * CAPE_PROVIDER_RECORDING_DELETE=off, and the box's off-server backups (stamped by deploy/backup.sh --recordings).
 */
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
