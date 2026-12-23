/**
 * An acceptance record, not a signature, and the owner's screens must say so (`ACCEPTANCE_NOTICE`). It
 * admits only the person who accepted. With "ask again" on, an acceptance of an older version no longer
 * counts.
 */
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { z } from "zod/v3";
import type { DbOrTx } from "@/lib/db/client";
import { cutDelivery } from "@/lib/rooms/deliver";
import { checkCut } from "@/lib/rooms/items";
import { RoomRefusal, sourceSpaceIds, type RoomRow } from "@/lib/rooms/rooms";
import { newest, type GateStepKind, type StepRow } from "./step";
import { DEFAULT_STATEMENT } from "../words";
import { wordingFrom, wordingShape } from "./wording";

const schema = z.object({
  ...wordingShape,
  pageId: z.string().min(1),
  versionId: z.string().min(1),
  /** The pinned version's number, as the owner's screen names it. */
  version: z.number().int().positive(),
  statement: z.string().min(1).max(400),
  /** A newly published version asks everyone to accept again. */
  askAgain: z.boolean(),
});

export type AcceptTermsConfig = z.infer<typeof schema>;

/** The terms as this view may show them, or why not. */
export type PreparedTerms = { ok: true; markdown: string; number: number; title: string; sha256: string } | { ok: false };


/** The terms' version as the boundary serves it: from the room's sources, not internal, a version that may leave. */
export async function termsFor(db: DbOrTx, room: RoomRow, config: Pick<AcceptTermsConfig, "pageId" | "versionId">): Promise<PreparedTerms> {
  const d = await cutDelivery(db, room, await sourceSpaceIds(db, room), config.pageId, config.versionId);
  if (!d.ok || d.page.kind !== "doc" || d.version.markdown === null) return { ok: false };
  return { ok: true, markdown: d.version.markdown, number: d.version.number, title: d.page.title, sha256: sha256Hex(d.version.markdown) };
}

export const acceptTerms: GateStepKind<AcceptTermsConfig, PreparedTerms> = {
  kind: "accept-terms",
  label: "Accept terms",
  describe: "They read terms you write in a doc here (an NDA, terms of use, a confidentiality note) and accept them with their name.",
  title: "Accept the terms",
  opensFor: { default: "each_person", choices: ["each_person"] },
  connected: () => true,
  source: null,
  schema,
  async configure(raw, { db, viewer, room }) {
    const pageId = (raw.pageId ?? "").trim();
    if (!pageId) throw new RoomRefusal("Choose the doc that holds the terms.");
    const v = (raw.version ?? "").trim();
    const number = v === "" || v === "latest" ? "latest" : Number(v);
    if (number !== "latest" && (!Number.isInteger(number) || number < 1)) throw new RoomRefusal("Choose which version of the terms to show.");
    const cut = await checkCut(db, viewer, room, pageId, number);
    if (cut.kind !== "doc") throw new RoomRefusal("Terms are a doc: write them in a doc in this room's space, then choose it.");
    const statement = (raw.statement ?? "").replace(/\s+/g, " ").trim() || DEFAULT_STATEMENT;
    if (statement.length > 400) throw new RoomRefusal("What they agree to is at most 400 characters.");
    return { ...wordingFrom(raw), pageId: cut.pageId, versionId: cut.versionId, version: cut.number, statement, askAgain: raw.askAgain === "on" };
  },
  prepare: (db, room, _step: StepRow, config) => termsFor(db, room, config),
  evaluate({ step, config, prepared, invitee, records }) {
    if (!prepared.ok) return { state: "locked", why: "not-ready" };
    // Another doc's acceptance never counts; another version of this one counts unless the step asks again.
    const mine = records.acceptances.filter((a) => a.stepId === step.id && a.inviteeId === invitee.id && a.pageId === config.pageId && (!config.askAgain || a.versionId === config.versionId));
    const last = newest(mine, (a) => a.acceptedAt);
    return last ? { state: "done", at: last.acceptedAt } : { state: "todo" };
  },
};
