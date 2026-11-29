import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { verifyFileRequest } from "@codefox/shared/contracts/files.ts";
import { logAccess, requestMeta } from "@/lib/admin/access-log";
import { clientIp } from "@/lib/auth/request-guard";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { fennecPeer } from "@/lib/fennec/settings";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";

export const dynamic = "force-dynamic";

/**
 * Plan 06 P1 (stage 9): a call's recording, fetched by Fennec when someone presses play there. The `FileRef` Cape sent
 * grants nothing: the request is signed with the pair secret over the timestamp, the app, this exact path and the org
 * (`@codefox/shared/contracts/files.ts`, 300 s skew), and Cape then checks what it owns — the client's link is on for
 * that org, the call was sent to Fennec with this very recording, and the audio is still kept. Fennec checks the
 * bytes against the reference's hash. Every fetch, refused or served, is in the access log as Fennec's
 * (`fennec.recording`), with the Fennec user it names (audit only, never authority) — a served one before its bytes
 * leave. Audio is never copied to Fennec.
 */
export async function GET(req: Request, ctx: { params: Promise<{ objectId: string }> }) {
  const peer = fennecPeer();
  if (!peer) return Response.json({ error: "not_configured" }, { status: 404 });
  if (!rateLimit("fennec-files", clientIp(req) ?? "unknown", { max: 120, windowMs: 60_000 }))
    return Response.json({ error: "rate_limited" }, { status: 429 });
  const { objectId } = await ctx.params;
  const url = new URL(req.url);
  const verified = verifyFileRequest({ pathWithQuery: url.pathname + url.search, headers: req.headers,
    secretFor: app => app === "fennec" ? peer.secret : null, allowedApps: ["fennec"] });
  const meta = requestMeta(req);
  // Review M11 (security): who pressed play is logged as proven only when Fennec signed the name (review F6); otherwise
  // it is Fennec's claim, logged as one.
  const proven = verified.ok && verified.requestedByVerified;
  const audit = (outcome: string, requestedBy: string | null = null) => logAccess(db, { userId: null, app: "fennec", action: "fennec.recording",
    subject: `recording:${objectId.slice(0, 40)}`, meta, detail: { outcome,
      ...(requestedBy ? { [proven ? "requestedBy" : "requestedByClaimed"]: requestedBy.slice(0, 320) } : {}) } });
  if (!verified.ok) { await audit(verified.code); return Response.json({ error: verified.code }, { status: verified.status }); }
  if (!/^rsg_[A-Za-z0-9]{16}$/.test(objectId)) { await audit("not_found", verified.requestedBy); return Response.json({ error: "not_found" }, { status: 404 }); }

  const [row] = await db.execute<{ storage_key: string | null; kept: boolean; org_id: string | null; enabled: boolean | null; exported: boolean }>(sql`
    SELECT s.storage_key, (s.deleted_at IS NULL AND s.storage_key IS NOT NULL AND s.import_state IN ('imported', 'attribution_suspect')) AS kept,
      f.org_id, f.enabled,
      EXISTS (SELECT 1 FROM fennec_deliveries d WHERE d.interaction_id = i.id AND d.event_type = 'call.completed'
        AND d.body->'recording'->>'objectId' = s.id) AS exported
    FROM recording_segments s JOIN recordings r ON r.id = s.recording_id JOIN interactions i ON i.id = r.interaction_id
    LEFT JOIN fennec_links f ON f.client_id = i.client_id
    WHERE s.id = ${objectId}`);
  const refuse = async (code: "not_found" | "org_mismatch" | "not_exportable", status: number) => {
    await audit(code, verified.requestedBy); return Response.json({ error: code }, { status });
  };
  if (!row) return refuse("not_found", 404);
  // Another tenant's Fennec, or one this client was never linked to, is refused before anything else is said.
  if (!row.org_id || row.org_id !== verified.orgId) return refuse("org_mismatch", 403);
  if (!row.enabled || !row.exported) return refuse("not_exportable", 403);
  if (!row.kept || !row.storage_key) return refuse("not_found", 404);
  const root = path.resolve(env().STORAGE_DIR), file = path.resolve(root, row.storage_key);
  if (!file.startsWith(root + path.sep)) return refuse("not_found", 404);
  const bytes = await readFile(file).catch(() => null);
  if (!bytes) return refuse("not_found", 404);
  await audit("served", verified.requestedBy);
  const mp3 = path.extname(row.storage_key) === ".mp3";
  return new Response(new Uint8Array(bytes), { headers: { "content-type": mp3 ? "audio/mpeg" : "audio/wav", "content-length": String(bytes.length),
    "cache-control": "private, no-store", "x-robots-tag": "noindex" } });
}
