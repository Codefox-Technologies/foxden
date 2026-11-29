/**
 * `edit_page` (design §12, release 3): small edits to a doc (lib/doc/edits.ts), made into the whole doc under the page
 * lock and written through the write path exactly as `save_page` writes one (`writeOrPropose`, channel `mcp`, with
 * the call's session): a version where the caller's saves land, merged three ways into a live session while people
 * are editing (`merge.ts`), or a proposal where AI only proposes. Nothing here decides who may write.
 *
 * - **The base.** Edits apply to the version the caller read (`baseVersion`), and the write path refuses it as stale
 *   once the page has moved on. Edits that only add text (`addsOnly`) may name none: they apply to the latest version
 *   as the lock finds it, so an append lands whatever was saved since, as a live session's edits do.
 * - **Idempotency.** The write path keeps the receipt (or the proposal) under the call's key, hashed from what was
 *   asked rather than the doc it became (`WriteInput.requestHash`): a retry is answered from it before anything is
 *   applied again, even when the page has moved on since the first call (its own version among what moved it).
 * - **§16.4.** An agent identity never reads a credential-flagged version, so it may not edit one by matching its
 *   text or its headings (a miss would say what the text holds). Adding at its top or end reads nothing, and is let
 *   through.
 */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb, type Db, type Tx } from "@/lib/db/client";
import { withPageLock } from "@/lib/doc/log";
import { addsOnly, applyEdits, blind, type Applied, type Edit, type EditMiss } from "@/lib/doc/edits";
import { proposals, versions, writeReceipts } from "@/lib/db/schema";
import { mirroredRefusal } from "@/lib/mirror/source";
import { proposeLocked, type ProposeRefused } from "@/lib/proposals/write";
import { askedTail, pageAccess, type Actor } from "./access";
import { latestVersion } from "./versions";
import { writeOrPropose, type WriteApplied, type WriteProposed, type WriteRefused, type WriteResult } from "./write";

export interface EditInput {
  actor: Actor;
  organisationId: string;
  pageId: string;
  /** The version the edits were made against; null for the latest, which only edits that add text may ask for. */
  baseVersion: number | null;
  edits: Edit[];
  /** 1 to 200 characters, unique per actor: a retry sends the same one. */
  idempotencyKey: string;
  mcpSessionId?: string | null;
  note?: string | null;
  /**
   * The doc the edits made, changed once more before it is written, under the page lock (`edit_page`'s
   * `link_mentions`, H18): given the edited doc and the text the edits were applied to. Pure, and given everything it
   * needs beforehand, so nothing waits on the lock for it. Never called for a retry answered from what the first call
   * left.
   */
  prepare?: (edited: string, base: string, baseFlagged: boolean) => string;
  /** `edit_page`'s `link_mentions`, as sent: part of the request (its hash) only where sent. */
  linkMentions?: boolean;
}

export type EditRefused =
  | { ok: false; reason: "edit-missed"; miss: EditMiss; version: number | null; currentVersion: number | null }
  | { ok: false; reason: "flagged"; message: string }
  | { ok: false; reason: "base-needed"; message: string };

/** A written edit: the version or proposal, the version it was applied to, and what each edit did (null on a retry). */
export type EditDone = (WriteApplied | WriteProposed) & { appliedTo: number | null; applied: Applied[] | null };

export type EditResult = EditDone | WriteRefused | ProposeRefused | EditRefused;

const NOT_FOUND: WriteRefused = { ok: false, reason: "not-found", message: "There is no page with that id that you can open." };
const NOT_A_DOC: WriteRefused = { ok: false, reason: "not-a-doc", message: "This page holds a file or an artifact, not a doc's text: send save_page a new version instead." };

const requestHashOf = (input: EditInput) =>
  createHash("sha256")
    .update(JSON.stringify(["edit_page", input.pageId, input.baseVersion, input.edits, input.note ?? null, input.mcpSessionId ?? null, ...askedTail(input.linkMentions)]))
    .digest("hex");

const byKey = (input: EditInput) => ({ organisationId: input.organisationId, actorId: input.actor.id, key: input.idempotencyKey });

async function hasReceipt(tx: Tx, input: EditInput): Promise<boolean> {
  const k = byKey(input);
  const [row] = await tx.select({ key: writeReceipts.idempotencyKey }).from(writeReceipts).where(and(eq(writeReceipts.organisationId, k.organisationId), eq(writeReceipts.actorId, k.actorId), eq(writeReceipts.idempotencyKey, k.key)));
  return !!row;
}

async function priorProposal(tx: Tx, input: EditInput): Promise<{ baseVersion: number } | null> {
  const k = byKey(input);
  const [row] = await tx.select({ baseVersion: proposals.baseVersion }).from(proposals).where(and(eq(proposals.organisationId, k.organisationId), eq(proposals.proposerId, k.actorId), eq(proposals.idempotencyKey, k.key)));
  return row ?? null;
}

const done = (r: WriteResult | WriteProposed | ProposeRefused, appliedTo: number | null, applied: Applied[] | null): EditResult => (r.ok ? { ...r, appliedTo, applied } : r);

export async function editPage(input: EditInput, db: Db = getDb()): Promise<EditResult> {
  if (input.baseVersion === null && !addsOnly(input.edits)) {
    return { ok: false, reason: "base-needed", message: "Send base_version, the version you read: only edits that add text (append, prepend, insert_after_section) may leave it out." };
  }
  // Before the lock, so a missing page takes none.
  const access = await pageAccess(db, input);
  if (!access) return NOT_FOUND;
  if (access.mirror) return { ok: false, reason: "mirrored", message: mirroredRefusal(access.mirror) };
  if (access.page.kind !== "doc") return NOT_A_DOC;
  const requestHash = requestHashOf(input);

  return withPageLock(db, input.pageId, async (tx): Promise<EditResult> => {
    const latest = await latestVersion(tx, input.pageId);
    const current = latest?.number ?? null;
    // The write path takes the lock again in this transaction (a savepoint), so nothing moves between the read and the write.
    const write = (baseVersion: number | null, markdown: string) =>
      writeOrPropose(
        { actor: input.actor, organisationId: input.organisationId, pageId: input.pageId, baseVersion, markdown, channel: "mcp", idempotencyKey: input.idempotencyKey, mcpSessionId: input.mcpSessionId, note: input.note, requestHash },
        tx,
      );

    // A retry is answered from what the first call left, whatever the page says now; another request's key is refused.
    if (await hasReceipt(tx, input)) return done(await write(input.baseVersion ?? current, latest?.markdown ?? ""), null, null);
    const prior = await priorProposal(tx, input);
    if (prior) {
      const p = await proposeLocked(tx, { actor: input.actor, organisationId: input.organisationId, pageId: input.pageId, baseVersion: prior.baseVersion, markdown: "", note: input.note, idempotencyKey: input.idempotencyKey, mcpSessionId: input.mcpSessionId, requestHash });
      return p.ok ? { ...p, outcome: "proposed", appliedTo: p.baseVersion, applied: null } : p;
    }

    const base = input.baseVersion ?? current;
    let text = "";
    let flagged = false;
    if (base !== null) {
      const [v] = await tx.select({ markdown: versions.markdown, flagged: versions.credentialFlagged }).from(versions).where(and(eq(versions.pageId, input.pageId), eq(versions.number, base)));
      if (!v) return { ok: false, reason: "stale-base", currentVersion: current, message: `The page has no version ${base}; its latest is ${current ?? "none"}. Read it and edit that version.` };
      if (v.markdown === null) return NOT_A_DOC;
      if (v.flagged && input.actor.kind === "agent" && !blind(input.edits)) {
        return { ok: false, reason: "flagged", message: "This version holds a credential-shaped value, so an agent identity cannot read or match its text. Only appending or prepending with no section is possible." };
      }
      text = v.markdown;
      flagged = v.flagged;
    }
    const edited = applyEdits(text, input.edits);
    if (!edited.ok) return { ok: false, reason: "edit-missed", miss: edited.miss, version: base, currentVersion: current };
    const markdown = input.prepare ? input.prepare(edited.markdown, text, flagged) : edited.markdown;
    return done(await write(base, markdown), base, edited.applied);
  });
}
