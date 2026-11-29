import { eq } from "drizzle-orm";
import { verifySvixSignature } from "@codefox/shared/contracts/svix.ts";
import { appendEvent } from "@/lib/audit/log";
import { env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import { documents, emailBounces } from "@/lib/db/schema";

/**
 * POST /api/hooks/email — Resend delivery/bounce webhook ingest (spec §9).
 *
 * Svix signature verification (headers, ±5-minute replay window and the
 * constant-time compare) lives in `@codefox/shared/contracts/svix.ts` — the
 * same verifier Fennec's `/api/webhooks/resend` uses; this file was the second
 * hand-rolled copy of it.
 *
 * Event mapping (our ids come back via the tags attached at send):
 * - email.delivered  → audit `email_delivered{recipientId, emailType}`
 * - email.bounced    → audit `email_bounced{…, bounceType?}` + upsert
 *                      email_bounces (bounces gate future sends)
 * - email.complained → upsert email_bounces with bounce_type 'complaint'
 *                      only — a complaint is not §7 evidence
 * Verified payloads always get a fast 2xx (Resend retries non-2xx):
 * events without our tags, unhandled types, and events whose document no
 * longer exists are acknowledged 202 and write nothing they can't.
 */

export const dynamic = "force-dynamic";

/** Tags as sent (`{name,value}[]`) or as some payloads echo them (record). */
function tagsOf(data: Record<string, unknown>): Record<string, string> {
  const tags = data.tags;
  const out: Record<string, string> = {};
  if (Array.isArray(tags)) {
    for (const t of tags) {
      const tag = t as { name?: unknown; value?: unknown };
      if (typeof tag?.name === "string" && typeof tag.value === "string") out[tag.name] = tag.value;
    }
  } else if (tags && typeof tags === "object") {
    for (const [k, v] of Object.entries(tags)) if (typeof v === "string") out[k] = v;
  }
  return out;
}

function addressesOf(data: Record<string, unknown>): string[] {
  const to = data.to;
  if (typeof to === "string") return [to];
  if (Array.isArray(to)) return to.filter((x): x is string => typeof x === "string");
  return [];
}

async function upsertBounces(
  dbx: DbOrTx,
  addresses: string[],
  bounceType: string | null,
): Promise<void> {
  for (const addr of addresses) {
    await dbx
      .insert(emailBounces)
      .values({ email: addr.toLowerCase(), bounceType, lastBounceAt: new Date() })
      .onConflictDoUpdate({
        target: emailBounces.email,
        set: { bounceType, lastBounceAt: new Date() },
      });
  }
}

/** Audit events FK documents; a purged doc's late webhook must not 500-loop. */
async function documentExists(id: string): Promise<boolean> {
  const [row] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.id, id))
    .limit(1);
  return row !== undefined;
}

const unauthorized = () => Response.json({ error: "invalid signature" }, { status: 401 });
const ignored = () => Response.json({ ignored: true }, { status: 202 });

export async function POST(req: Request): Promise<Response> {
  const secret = env().RESEND_WEBHOOK_SECRET;
  if (!secret) {
    return Response.json({ error: "webhook ingest not configured" }, { status: 501 });
  }

  const headers = {
    id: req.headers.get("svix-id"),
    timestamp: req.headers.get("svix-timestamp"),
    signatures: req.headers.get("svix-signature"),
  };

  const raw = await req.text();
  if (!verifySvixSignature(headers, raw, secret)) return unauthorized();

  let event: { type?: unknown; data?: unknown };
  try {
    event = JSON.parse(raw) as { type?: unknown; data?: unknown };
  } catch {
    return ignored(); // authentic but unparseable — nothing to retry
  }
  const data = (event.data ?? {}) as Record<string, unknown>;
  const tags = tagsOf(data);
  // email_type is on every mail we send: its absence means the event is not
  // ours (another app on the same Resend account) — acknowledge, ignore.
  if (!tags.email_type) return ignored();

  switch (event.type) {
    case "email.delivered": {
      if (!tags.document_id || !tags.recipient_id || !(await documentExists(tags.document_id))) {
        return ignored();
      }
      await appendEvent(db, {
        documentId: tags.document_id,
        type: "email_delivered",
        payload: { recipientId: tags.recipient_id, emailType: tags.email_type },
      });
      return Response.json({ ok: true });
    }
    case "email.bounced": {
      const bounce = data.bounce as { type?: unknown } | undefined;
      const bounceType = typeof bounce?.type === "string" ? bounce.type : undefined;
      const audited =
        tags.document_id && tags.recipient_id && (await documentExists(tags.document_id));
      // Domain write + its audit event commit together (plan-global rule).
      await db.transaction(async (tx) => {
        await upsertBounces(tx, addressesOf(data), bounceType ?? null);
        if (audited) {
          await appendEvent(tx, {
            documentId: tags.document_id,
            type: "email_bounced",
            payload: { recipientId: tags.recipient_id, emailType: tags.email_type, bounceType },
          });
        }
      });
      return Response.json({ ok: true });
    }
    case "email.complained": {
      await upsertBounces(db, addressesOf(data), "complaint");
      return Response.json({ ok: true });
    }
    default:
      return ignored();
  }
}
