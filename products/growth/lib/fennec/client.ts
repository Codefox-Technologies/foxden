import {
  type GrowthTimelineBatch,
} from "@codefox/shared/contracts/growth-fennec.ts";
import type { PeerResult } from "@codefox/shared/contracts/peer.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import {
  timelineTell,
} from "@codefox/shared/suite/fennec-growth-messages.ts";
import type { SuiteMessage } from "@codefox/shared/suite/message.ts";
import { fennecPeer } from "@/lib/config/env";
import { practiceFetch } from "./practice";

/**
 * Growth's one way to ask Fennec anything (the link, `@codefox/shared/contracts/growth-fennec.ts`): Culpeo's `ask`,
 * one message through its suite door with the pair secret, never following a redirect, never cached, within a time
 * limit, and the answer read by the contract's own schema. Asked by Growth's server and worker only, never a browser.
 *
 * Where Culpeo's answers null, this says why, because the link's settings page and a waiting send show it: `off` (no
 * link), `unreachable` (no answer in time, or no connection), `refused` (Fennec said no: a secret that differs, or the
 * link switched off there), `busy` (Fennec asked Growth to slow down), `unreadable` (an answer the contract refuses).
 */
export type FennecTrouble = "off" | "unreachable" | "refused" | "busy" | "unreadable";
export type Asked<T> = { ok: true; data: T } | { ok: false; why: FennecTrouble; status?: number };

/** How long Growth waits for one answer. */
export const ASK_TIMEOUT_MS = 15_000;

type Fetch = typeof fetch;
let fetchForTests: Fetch | null = null;

/** Tests point Growth at a stand-in Fennec's fetch; nothing else calls this. */
export function setFennecFetchForTests(f: Fetch | null): void {
  fetchForTests = f;
}

// The practice Fennec (`FENNEC_FAKE_DIR`, the preview) answers in this process: nothing leaves the box.
const fetchImpl = () => fetchForTests ?? practiceFetch() ?? undefined;

export async function askFennec<Ask, Answer>(message: SuiteMessage<Ask, Answer>, data: Ask, timeoutMs = ASK_TIMEOUT_MS): Promise<Asked<Answer>> {
  const peer = fennecPeer();
  if (!peer) return { ok: false, why: "off" };
  return asked(await askPeer(message, data, { from: "growth", to: "fennec", peer, timeoutMs, fetchImpl: fetchImpl() }));
}

/** What Growth puts on Fennec's timeline, a batch at a time: an event Fennec takes once. */
export const tellFennec = (batch: GrowthTimelineBatch) => askFennec(timelineTell, batch);

function asked<T>(r: PeerResult<T>): Asked<T> {
  if (r.ok) return { ok: true, data: r.data };
  if (r.why === "status") {
    const why: FennecTrouble = r.status === 429 ? "busy" : r.status >= 500 && r.status !== 503 ? "unreachable" : "refused";
    return { ok: false, why, status: r.status };
  }
  return { ok: false, why: r.why === "unreadable" ? "unreadable" : "unreachable" };
}
