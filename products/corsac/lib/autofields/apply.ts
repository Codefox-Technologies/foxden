import { and, eq, isNotNull } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { fields as fieldsTable, recipients as recipientsTable, users } from "@/lib/db/schema";
import { addField, type FieldRow } from "@/lib/documents/fields";
import { requireDraftDocument } from "@/lib/documents/recipients";
import { InvalidStateError } from "@/lib/documents/service";
import { getObject } from "@/lib/storage";
import type { FracRect } from "@/lib/seal/transform";
import { detectFields, OVERLAP_IOU, type DetectionSummary } from "./detect";
import { iou } from "./geometry";
import { resolvePartyHintsWithLlm } from "./party-llm";
import { llmClient } from "@/lib/ai/client";
import { meteredLlmClient } from "@/lib/ai/usage";

/**
 * Everything goes through `addField`, so a detected field obeys the same draft guard, geometry validation and
 * signer rules as a hand-placed one.
 */

export interface ApplyResult {
  added: FieldRow[];
  summary: DetectionSummary;
  duplicates: number;
}

/**
 * A tag's `role=` matches a signer's template role name, then their display name, then their email or its
 * local part, all case-insensitive. Only a template has role names; on a plain document the tag must name the
 * person. Anything unmatched goes to the first signer in signing order.
 */
function resolveRecipient(
  role: string | null,
  signers: { id: string; name: string; email: string; roleName: string | null }[],
): string | null {
  if (signers.length === 0) return null;
  if (role) {
    const want = role.trim().toLowerCase();
    const match = signers.find(
      (s) =>
        s.roleName?.toLowerCase() === want ||
        s.name.toLowerCase() === want ||
        s.email.toLowerCase() === want ||
        s.email.toLowerCase().split("@")[0] === want,
    );
    if (match) return match.id;
  }
  return signers[0].id;
}

/** Makes a second run idempotent. */
function alreadyPlaced(
  existing: { page: number; x: number; y: number; w: number; h: number }[],
  page: number,
  rect: FracRect,
): boolean {
  return existing.some((f) => f.page === page && iou(f, rect) > OVERLAP_IOU);
}

export async function applyDetectedFields(
  db: Db,
  docId: string,
  opts: { replaceDetected?: boolean } = {},
): Promise<ApplyResult> {
  const doc = await requireDraftDocument(db, docId);
  if (!doc.sourceFileKey) throw new InvalidStateError("this document has no source PDF");

  const signers = (
    await db.select().from(recipientsTable).where(eq(recipientsTable.documentId, docId))
  )
    .filter((r) => r.role === "signer")
    .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
  if (signers.length === 0)
    throw new InvalidStateError("add a signer before detecting fields: fields belong to a signer");

  const bytes = await getObject(doc.sourceFileKey);
  const { candidates, summary } = await detectFields(bytes);

  // A prior run's guesses are left out of the dedupe here and deleted just before the new ones are written,
  // after every step that can refuse (the AI allowance among them), so a refusal keeps them.
  const existing = (await db.select().from(fieldsTable).where(eq(fieldsTable.documentId, docId))).filter(
    (f) => !opts.replaceDetected || f.detectedSource === null,
  );
  const placed = existing.map((f) => ({ page: f.page, x: f.x, y: f.y, w: f.w, h: f.h }));

  // Guesses carry no `role=`, so on a document with two signers partyHint (heuristics.ts) spreads them: each
  // distinct hint, in first-seen order, goes to the next signer. The sender comes last, because a field asking a
  // party to fill in is rarely theirs.
  let ownerEmail: string | null = null;
  if (doc.ownerId) {
    const [owner] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, doc.ownerId))
      .limit(1);
    ownerEmail = owner?.email.toLowerCase() ?? null;
  }
  const isSender = (s: { email: string }) => ownerEmail !== null && s.email.toLowerCase() === ownerEmail;
  const priority = [...signers.filter((s) => !isSender(s)), ...signers.filter(isSender)];

  // Optional LLM refinement. Every hint it does not confidently answer, all of them when no gateway is
  // configured, falls through to the round-robin.
  const distinctHints = [
    ...new Set(candidates.filter((c) => c.role === null && c.partyHint).map((c) => c.partyHint!)),
  ];
  const llmAssignment =
    distinctHints.length > 0
      ? await resolvePartyHintsWithLlm(
          distinctHints.map((hint) => ({
            hint,
            label: candidates.find((c) => c.partyHint === hint)?.label ?? null,
          })),
          signers.map((s) => ({ id: s.id, name: s.name, email: s.email, isSender: isSender(s) })),
          // Counted against the owner's allowance on the playground (lib/ai/usage.ts).
          meteredLlmClient(llmClient(), doc.ownerId, db),
        )
      : new Map<string, string>();

  const partyAssignment = new Map<string, string>(llmAssignment);
  function resolveByPartyHint(hint: string): string {
    let id = partyAssignment.get(hint);
    if (!id) {
      id = priority[partyAssignment.size % priority.length].id;
      partyAssignment.set(hint, id);
    }
    return id;
  }

  if (opts.replaceDetected)
    await db
      .delete(fieldsTable)
      .where(and(eq(fieldsTable.documentId, docId), isNotNull(fieldsTable.detectedSource)));

  const added: FieldRow[] = [];
  let duplicates = 0;
  for (const c of candidates) {
    if (alreadyPlaced(placed, c.page, c.rect)) {
      duplicates++;
      continue;
    }
    const recipientId =
      c.role === null && c.partyHint && signers.length > 1
        ? resolveByPartyHint(c.partyHint)
        : resolveRecipient(c.role, signers);
    if (!recipientId) continue;
    const row = await addField(db, docId, {
      recipientId,
      type: c.type,
      page: c.page,
      ...c.rect,
      required: c.required,
      detectedSource: c.source,
      ...(c.label ? { label: c.label.slice(0, 200) } : {}),
      ...(c.options ? { options: c.options } : {}),
    });
    added.push(row);
    // Later candidates dedupe against what this run just wrote, too.
    placed.push({ page: c.page, ...c.rect });
  }

  return { added, summary, duplicates };
}

/** Drops only fields a detection run wrote (`detectedSource` set); a field placed by hand is never touched. */
export async function redetectFields(db: Db, docId: string): Promise<ApplyResult> {
  return applyDetectedFields(db, docId, { replaceDetected: true });
}

