import { originFor } from "@codefox/shared/apps/registry.ts";
import {
  PAMPAS_SECHURA_VERSION,
  type PampasBoardField,
  type SechuraForm,
} from "@codefox/shared/contracts/pampas-sechura.ts";
import type { Peer } from "@codefox/shared/contracts/peer.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { boardFormMake, boardForms as formsOfBoard } from "@codefox/shared/suite/sechura-messages.ts";
import type { Actor } from "@/lib/access/actor";
import { env } from "@/lib/config/env";
import { peerRefused } from "@/lib/ops/log";

/**
 * Pampas owns its forms: what is read here is never stored. Each ask names the person it is for. Staff
 * surfaces only: the client portal never imports this module.
 */
const READ_TIMEOUT_MS = 4_000;
const MAKE_TIMEOUT_MS = 10_000;

/** Null while this install is not linked to a Pampas. */
export function pampasPeer(): Peer | null {
  const secret = env().PAMPAS_SECHURA_SECRET;
  const origin = originFor("pampas", process.env);
  return secret && origin ? { origin, secret } : null;
}

/** Only links into the Pampas this install is linked to are drawn or followed. */
export function opensInPampas(url: string): boolean {
  const peer = pampasPeer();
  return !!peer && url.startsWith(`${peer.origin}/`);
}

/** `refused`: Pampas holds another secret, so asking again changes nothing. */
export type BoardForms = { state: "found"; forms: SechuraForm[] } | { state: "no_access" | "unreachable" | "refused" };

/** For a person who can read the board here. */
export async function boardForms(viewer: Actor, boardId: string): Promise<BoardForms | null> {
  const peer = pampasPeer();
  if (!peer) return null;
  const viewerEmail = viewer.principal.email;
  if (!viewerEmail) return { state: "no_access" };
  const answer = await askPeer(formsOfBoard, { viewerEmail, boardId }, { from: "sechura", to: "pampas", peer, timeoutMs: READ_TIMEOUT_MS });
  if (!answer.ok) return { state: peerRefused("pampas", answer) ? "refused" : "unreachable" };
  return answer.data.state === "found" ? { state: "found", forms: answer.data.forms.filter((f) => opensInPampas(f.url)) } : answer.data;
}

export type MadeForm = { state: "made"; url: string } | { state: "no_access" } | { state: "unreachable" } | { state: "refused" };

/** The caller has checked that `viewer` may add records to it. */
export async function makeBoardForm(viewer: Actor, board: { id: string; name: string }, fields: PampasBoardField[]): Promise<MadeForm | null> {
  const peer = pampasPeer();
  if (!peer) return null;
  const viewerEmail = viewer.principal.email;
  if (!viewerEmail) return { state: "no_access" };
  const answer = await askPeer(boardFormMake, { v: PAMPAS_SECHURA_VERSION, viewerEmail, board, fields }, {
    from: "sechura", to: "pampas", peer, timeoutMs: MAKE_TIMEOUT_MS,
  });
  if (!answer.ok) return { state: peerRefused("pampas", answer) ? "refused" : "unreachable" };
  if (answer.data.state === "no_access") return answer.data;
  return opensInPampas(answer.data.url) ? { state: "made", url: answer.data.url } : { state: "unreachable" };
}

