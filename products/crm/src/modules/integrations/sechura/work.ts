import { and, eq, isNull } from "drizzle-orm";
import { originFor } from "@codefox/shared/apps/registry.ts";
import {
  type FennecDeliveredResponse,
  type FennecWorkRecord,
} from "@codefox/shared/contracts/fennec-sechura.ts";
import type { Peer } from "@codefox/shared/contracts/peer.ts";
import { askPeer, suiteCall } from "@codefox/shared/suite/call.ts";
import { workDelivered, workOfCompany, workOfDeal } from "@codefox/shared/suite/sechura-messages.ts";
import { env } from "@/config/env";
import type { Db } from "@/db/client";
import { users } from "@/db/schema";
import { passwordIsTheDoor } from "@/modules/auth/onboarding";

/**
 * Asked as the person looking, by their email address, so they see only what they would there; read as the
 * page opens and never kept.
 * The address must be proved by the sign-in. Where a password is Fennec's only door, a manager could open
 * an account at any address and read as that person, so nobody is asked for there.
 * - `off`: not linked, or its people's addresses are not proved.
 * - `silent`: linked, and it did not answer (or is too old to).
 * - `none`: no client account is linked to the company, or this person has no place there. The two read
 * the same, so the card tells nobody which companies are clients.
 * - `linked`: the client account's name and its open records, soonest due first.
 */
export type WorkView =
  | { state: "off" }
  | { state: "silent" }
  | { state: "none" }
  | { state: "linked"; account: string; records: FennecWorkRecord[]; more: number };

const READ_TIMEOUT_MS = 4_000;

function peer(): Peer | null {
  const secret = env().SECHURA_FENNEC_SECRET;
  const origin = originFor("sechura", process.env);
  return secret && origin ? { origin, secret } : null;
}

async function emailOf(db: Db, userId: string): Promise<string | null> {
  const [row] = await db.select({ email: users.email }).from(users).where(and(eq(users.id, userId), isNull(users.disabledAt))).limit(1);
  return row?.email ?? null;
}

export async function workOf(db: Db, input: { companyId: string; userId: string }): Promise<WorkView> {
  const to = peer();
  if (!to || passwordIsTheDoor()) return { state: "off" };
  const viewerEmail = await emailOf(db, input.userId);
  if (!viewerEmail) return { state: "none" };
  const answer = await askPeer(workOfCompany, { companyId: input.companyId, viewerEmail }, { from: "fennec", to: "sechura", peer: to, timeoutMs: READ_TIMEOUT_MS });
  if (!answer.ok) return { state: "silent" };
  if (answer.data.state !== "linked") return { state: "none" };
  // A link is drawn only when it leads to the app this Fennec is linked to.
  const records = answer.data.records.filter((record) => record.url.startsWith(`${to.origin}/`));
  return { state: "linked", account: answer.data.account, records, more: answer.data.more + answer.data.records.length - records.length };
}

export type Delivered = { state: "off" | "silent" | "none" } | Extract<FennecDeliveredResponse, { state: "linked" }>;

/** What was finished for a company in Sechura since `since`, for whoever renews it. Asked with {@link workOf}'s rules. */
export async function deliveredSince(db: Db, input: { companyId: string; userId: string; since: Date }): Promise<Delivered> {
  const to = peer();
  if (!to || passwordIsTheDoor()) return { state: "off" };
  const viewerEmail = await emailOf(db, input.userId);
  if (!viewerEmail) return { state: "none" };
  const answer = await suiteCall(workDelivered, { companyId: input.companyId, viewerEmail, since: input.since.toISOString() }, { from: "fennec", to: "sechura", peer: to, timeoutMs: READ_TIMEOUT_MS });
  if (!answer.ok) return { state: "silent" };
  if (answer.data.state !== "linked") return { state: "none" };
  return { ...answer.data, latest: answer.data.latest.filter((record) => record.url.startsWith(`${to.origin}/`)) };
}

/**
 * The client's project, once the deal is won. Asked with the same rules as {@link workOf}. `hidden` counts
 * what was made and they may not open there. Null when there is nothing to say.
 */
export async function madeFromDeal(db: Db, input: { dealId: string; userId: string }): Promise<{ records: FennecWorkRecord[]; hidden: number } | null> {
  const to = peer();
  if (!to || passwordIsTheDoor()) return null;
  const viewerEmail = await emailOf(db, input.userId);
  if (!viewerEmail) return null;
  const answer = await askPeer(workOfDeal, { dealId: input.dealId, viewerEmail }, { from: "fennec", to: "sechura", peer: to, timeoutMs: READ_TIMEOUT_MS });
  if (!answer.ok || answer.data.state !== "found") return null;
  const records = answer.data.records.filter((record) => record.url.startsWith(`${to.origin}/`));
  const { hidden } = answer.data;
  return records.length || hidden ? { records, hidden } : null;
}
