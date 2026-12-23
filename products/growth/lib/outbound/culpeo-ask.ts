import { askPeer } from "@codefox/shared/suite/call.ts";
import type { SuiteMessage } from "@codefox/shared/suite/message.ts";
import { culpeoLink, practiceCulpeoFetch } from "./practice-culpeo";

/**
 * `off`: no link. `absent`: a Culpeo from before the message. `refused`: Culpeo said no (a secret that
 * differs). `unreachable`: no answer in time. `unreadable`: an answer the contract refuses.
 */
export type CulpeoTrouble = "off" | "absent" | "refused" | "unreachable" | "unreadable";
export type CulpeoAsked<T> = { ok: true; data: T } | { ok: false; why: CulpeoTrouble };

export async function askCulpeoDoor<Ask, Answer>(message: SuiteMessage<Ask, Answer>, data: Ask, opts: { at?: Date; timeoutMs?: number } = {}): Promise<CulpeoAsked<Answer>> {
  const peer = culpeoLink();
  if (!peer) return { ok: false, why: "off" };
  // The practice Culpeo answers in this process, on the pass's clock.
  const r = await askPeer(message, data, { from: "growth", to: "communications", peer, timeoutMs: opts.timeoutMs ?? 15_000,
    fetchImpl: peer.practice ? practiceCulpeoFetch(peer.practice, opts.at) : undefined });
  if (r.ok) return { ok: true, data: r.data };
  if (r.why === "status") return { ok: false, why: r.status === 404 ? "absent" : r.status >= 500 || r.status === 429 ? "unreachable" : "refused" };
  return { ok: false, why: r.why === "unreadable" ? "unreadable" : "unreachable" };
}
