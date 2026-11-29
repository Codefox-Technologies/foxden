import { randomId } from "@codefox/shared/ids/index.ts";
import { and, eq, lt } from "drizzle-orm";
import { fileTypeFromBuffer } from "file-type";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { signatureHandoffs } from "@/lib/db/schema";
import type { RespondentSession } from "@/lib/db/schema";
import { alphabet, newId } from "@/lib/ids";
import { draftRecipient, loadDraft, sessionMismatch } from "@/lib/responses/drafts";

/**
 * "Sign on my phone" — Corsac Sign's handoff, on Pampas's draft model.
 *
 * A handoff row is a CAPABILITY, and a weak one on purpose. Anyone who can see
 * the desktop screen can photograph the QR, so the design assumes the pair
 * code is public the moment it is drawn:
 *
 *   1. A resolved handoff can do exactly one thing: deliver one PNG for one
 *      signature field of one draft. It cannot read the draft, cannot answer,
 *      cannot enumerate, and cannot be replayed.
 *   2. What the phone delivers is a PROPOSAL. The desktop session that minted
 *      the code looks at it and, if it accepts, pushes the bytes through the
 *      ordinary upload pipeline itself — so admission, sharp re-encode and
 *      quotas apply exactly as to a mark drawn on the desktop, and the file
 *      row is written by the authenticated draft, never by the phone.
 *   3. The phone authenticates nothing. Its only identifier is the code.
 */

/** ~71 bits. Guessing is bounded by entropy plus the durable per-row counter, not by an IP limiter. */
const PAIR_CODE_LENGTH = 12;
const pairCode = () => randomId(PAIR_CODE_LENGTH, alphabet);

/** Short enough that a stale code on a screen is useless, long enough to walk to your phone. */
export const TTL_MS = 10 * 60 * 1000;

/** At the cap the row dies rather than the request being throttled. */
export const MAX_FAILED_RESOLVES = 5;

/** Mirrors SIGNATURE_MAX_BYTES in sessions.ts: the proposal is held to the cap the upload will apply. */
export const MAX_HANDOFF_PNG_BYTES = 262_144;

export const HANDOFF_STATUS: Record<string, number> = {
  draft_not_found: 404,
  already_submitted: 409,
  uploads_closed: 409,
  upload_field_invalid: 422,
  respondent_session_expired: 401,
  handoff_unavailable: 409,
  handoff_not_found: 404,
  handoff_not_captured: 409,
  upload_type_mismatch: 415,
  upload_too_large: 413,
};

type Fail = { ok: false; code: string };

/**
 * The phone leg carries a mark over a link the signer reads off a screen. Over
 * plain http that link, and the PNG on it, are readable and rewritable by
 * anything on the path — so the feature does not exist without TLS, rather
 * than existing weakly. A loopback origin is the one exception: it never
 * leaves the machine, and it is how the feature is exercised in development.
 */
export function handoffAvailable(origin = env().FORMS_ORIGIN): boolean {
  try {
    const u = new URL(origin);
    return u.protocol === "https:" || u.hostname === "localhost" || u.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

export async function mintHandoff(
  input: { resumeToken: string; fieldId: string },
  session: RespondentSession | null = null,
  now = new Date(),
): Promise<{ ok: true; id: string; url: string; expiresAt: string } | Fail> {
  if (!handoffAvailable()) return { ok: false, code: "handoff_unavailable" };
  const d = await loadDraft(input.resumeToken);
  if (!d) return { ok: false, code: "draft_not_found" };
  if (sessionMismatch(await draftRecipient(d.response.recipientId), session)) return { ok: false, code: "respondent_session_expired" };
  if (d.response.status !== "draft") return { ok: false, code: "already_submitted" };
  if (d.version.uploadsClosedAt !== null) return { ok: false, code: "uploads_closed" };
  const field = d.version.definition.fields.find((f) => f.id === input.fieldId);
  if (!field || field.type !== "signature") return { ok: false, code: "upload_field_invalid" };

  // One live handoff per draft: a screen showing two codes is two capabilities
  // outstanding for no gain. Anything already decided goes with it.
  await db.delete(signatureHandoffs).where(eq(signatureHandoffs.responseId, d.response.id));

  const id = newId("hof");
  const code = pairCode();
  const expiresAt = new Date(now.getTime() + TTL_MS);
  await db.insert(signatureHandoffs).values({ id, responseId: d.response.id, fieldId: field.id, pairCode: code, state: "pending", expiresAt });
  return { ok: true, id, url: `${env().FORMS_ORIGIN}/h/${code}`, expiresAt: expiresAt.toISOString() };
}

/**
 * Pair code → a handoff the phone may deliver to. Says the same thing for "no
 * such code", "expired" and "already used": a phone holding a guessed code
 * must not learn which guesses were close. A wrong guess counts against the
 * row it aimed at, durably; at the cap the row dies.
 */
export async function resolveHandoff(code: string, now = new Date()): Promise<{ ok: true; id: string; expiresAt: string } | Fail> {
  const [row] = await db.select().from(signatureHandoffs).where(eq(signatureHandoffs.pairCode, code)).limit(1);
  if (row && row.state === "pending" && row.expiresAt.getTime() >= now.getTime()) {
    return { ok: true, id: row.id, expiresAt: row.expiresAt.toISOString() };
  }
  if (row) {
    const next = row.failedResolves + 1;
    if (next >= MAX_FAILED_RESOLVES) await db.delete(signatureHandoffs).where(eq(signatureHandoffs.id, row.id));
    else await db.update(signatureHandoffs).set({ failedResolves: next }).where(eq(signatureHandoffs.id, row.id));
  }
  return { ok: false, code: "handoff_not_found" };
}

/** The phone's delivery: bytes on the row, state → captured. Nothing else changes. */
export async function captureHandoff(handoffId: string, png: Buffer, now = new Date()): Promise<{ ok: true } | Fail> {
  if (png.length > MAX_HANDOFF_PNG_BYTES) return { ok: false, code: "upload_too_large" };
  if ((await fileTypeFromBuffer(png))?.mime !== "image/png") return { ok: false, code: "upload_type_mismatch" };
  const [row] = await db.select({ id: signatureHandoffs.id, state: signatureHandoffs.state, expiresAt: signatureHandoffs.expiresAt })
    .from(signatureHandoffs).where(eq(signatureHandoffs.id, handoffId)).limit(1);
  if (!row || row.state !== "pending" || row.expiresAt.getTime() < now.getTime()) return { ok: false, code: "handoff_not_found" };
  await db.update(signatureHandoffs).set({ state: "captured", png, capturedAt: now })
    .where(and(eq(signatureHandoffs.id, row.id), eq(signatureHandoffs.state, "pending")));
  return { ok: true };
}

async function ownHandoff(resumeToken: string, handoffId: string, session: RespondentSession | null) {
  const d = await loadDraft(resumeToken);
  if (!d) return { ok: false as const, code: "draft_not_found" };
  if (sessionMismatch(await draftRecipient(d.response.recipientId), session)) return { ok: false as const, code: "respondent_session_expired" };
  const [row] = await db.select().from(signatureHandoffs)
    .where(and(eq(signatureHandoffs.id, handoffId), eq(signatureHandoffs.responseId, d.response.id))).limit(1);
  if (!row) return { ok: false as const, code: "handoff_not_found" };
  return { ok: true as const, row };
}

export type HandoffState = "pending" | "captured" | "consumed" | "discarded";

/**
 * The desktop's poll. Once captured, the proposal rides along as base64 so the
 * signer can look at it — this is the human gate, and the desktop needs the
 * bytes anyway to upload them if it says yes.
 */
export async function handoffStatus(
  resumeToken: string, handoffId: string, session: RespondentSession | null = null, now = new Date(),
): Promise<{ ok: true; id: string; state: HandoffState; pngBase64?: string; capturedAt?: string } | Fail> {
  const r = await ownHandoff(resumeToken, handoffId, session);
  if (!r.ok) return r;
  const { row } = r;
  const state: HandoffState = row.state === "pending" && row.expiresAt.getTime() < now.getTime() ? "discarded" : (row.state as HandoffState);
  return {
    ok: true, id: row.id, state,
    ...(state === "captured" && row.png ? { pngBase64: row.png.toString("base64"), capturedAt: row.capturedAt?.toISOString() } : {}),
  };
}

/**
 * The human gate. `accept` only records that the desktop took the proposal —
 * the bytes reach a files row through the desktop's own upload, not here.
 * `discard` keeps the row (state only) so a dropped proposal leaves a trace
 * until the sweep. Either way the bytes are cleared: nothing outlives the decision.
 */
export async function decideHandoff(
  resumeToken: string, handoffId: string, decision: "accept" | "discard", session: RespondentSession | null = null,
): Promise<{ ok: true } | Fail> {
  const r = await ownHandoff(resumeToken, handoffId, session);
  if (!r.ok) return r;
  if (r.row.state !== "captured") return { ok: false, code: "handoff_not_captured" };
  await db.update(signatureHandoffs).set({ state: decision === "accept" ? "consumed" : "discarded", png: null })
    .where(and(eq(signatureHandoffs.id, r.row.id), eq(signatureHandoffs.state, "captured")));
  return { ok: true };
}

/** Rows past their TTL, whatever their state: pending ones are dead codes, decided ones are done. Called by the retention sweep. */
export async function purgeExpiredHandoffs(now = new Date()): Promise<number> {
  const rows = await db.delete(signatureHandoffs).where(lt(signatureHandoffs.expiresAt, now)).returning({ id: signatureHandoffs.id });
  return rows.length;
}

