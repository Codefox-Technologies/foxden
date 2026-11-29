import { and, eq, isNotNull } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { fields as fieldsTable, recipients as recipientsTable, users } from "@/lib/db/schema";
import { addField, type FieldRow } from "@/lib/documents/fields";
import { requireDraftDocument } from "@/lib/documents/recipients";
import { InvalidStateError } from "@/lib/documents/service";
import { getObject } from "@/lib/storage";
import type { FracRect } from "@/lib/seal/transform";
import type { FieldCandidate } from "./candidate";
import { detectFields, OVERLAP_IOU, type DetectionSummary } from "./detect";
import { iou } from "./geometry";
import { resolvePartyHintsWithLlm } from "./party-llm";
import { llmClient } from "@/lib/ai/client";
import { meteredLlmClient } from "@/lib/ai/usage";

/**
 * Detect fields on a draft's source PDF and write the survivors.
 *
 * Everything goes through `addField`, so detected fields obey exactly the
 * same draft guard, geometry validation and signer rules as a hand-placed
 * one — this module chooses WHICH fields to add, never how to store them.
 */

export interface ApplyResult {
  added: FieldRow[];
  summary: DetectionSummary;
  /** Candidates dropped because a field is already sitting there. */
  duplicates: number;
}

/**
 * Which signer gets a candidate.
 *
 * A tag's `role=` matches a signer's template role name first, then their
 * display name, then their email (whole, or just the local part) — all
 * case-insensitive.
 *
 * Note which documents have role names: `addRecipient` sets `roleName` only
 * when the document is a TEMPLATE. So `{{...;role=Buyer}}` binds to a role
 * on a template, and on a one-off document it has to name the person
 * (`role=Ada`, `role=ada@x.com`) — a plain document has no roles to bind to.
 *
 * Anything unmatched (and every untagged candidate) goes to the first
 * signer in signing order: one signer is the overwhelmingly common case,
 * and a wrong-but-visible assignment is one click to fix in the inspector.
 */
export function resolveRecipient(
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

/** True when a field already occupies this spot — re-running is idempotent. */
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

  // Redetect replaces a prior run's guesses: they are left out of the dedupe
  // here and deleted just before the new ones are written, after every step
  // that can refuse (the AI allowance among them), so a refusal keeps them.
  const existing = (await db.select().from(fieldsTable).where(eq(fieldsTable.documentId, docId))).filter(
    (f) => !opts.replaceDetected || f.detectedSource === null,
  );
  const placed = existing.map((f) => ({ page: f.page, x: f.x, y: f.y, w: f.w, h: f.h }));

  // Heuristic guesses carry no explicit `role=` (only a tag can set that),
  // so resolveRecipient always sends them to the first signer — right for
  // the overwhelmingly common one-signer case, wrong the moment a document
  // has two: every guessed field piles onto the same person even when the
  // page visibly draws two signature blocks or names "Party A"/"Party B".
  // partyHint (heuristics.ts) is the fix — first-seen order maps each
  // distinct hint to the next signer in a PRIORITY order, deterministically
  // and stably across the whole run.
  //
  // Priority, not raw signing order: the document's owner drafted and is
  // sending it, so when they're one of the signers they're rarely the "other
  // side" a guessed party field is asking to be filled in by. Non-sender
  // signers go first in the round-robin; the sender only picks up a party
  // hint once every other signer already has one.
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

  // Optional LLM refinement, layered on top of the priority order above: it
  // gets the same signal (who's the sender) plus each hint's label text, and
  // may resolve a hint the mechanical pass would otherwise place by blind
  // rotation. Every hint it doesn't confidently answer — including all of
  // them when no gateway is configured — falls through to the round-robin.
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

/**
 * Start over: drop every field a PRIOR detection run wrote (any
 * `detectedSource`) and detect again from zero. A field placed by hand
 * (`detectedSource` is null) is never touched — this is "undo my guesses
 * and re-guess", not "clear the page".
 *
 * The common trigger is exactly what changed since the last run: a signer
 * added or removed, or a wrong assignment corrected by hand — this is the
 * one action that actually re-derives everything with today's recipient
 * list instead of leaving yesterday's guesses stranded next to it.
 */
export async function redetectFields(db: Db, docId: string): Promise<ApplyResult> {
  return applyDetectedFields(db, docId, { replaceDetected: true });
}

export type { FieldCandidate };
