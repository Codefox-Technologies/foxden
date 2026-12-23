import { createHash } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { decideAccess } from "@/lib/access/feed";
import type { Refused } from "@/lib/access/manage";
import type { DbOrTx } from "@/lib/db/client";
import { boards, reports, users, type RiderPart } from "@/lib/db/schema";
import { boardFingerprint, type BoardRow } from "./boards";
import { namesPeople, needsRevenueEye } from "./query";
import { openReport, questionOf, reportFingerprint, type ReportRow } from "./reports";
import type { User } from "@/lib/auth/session";
import { REPORT_REFUSE } from "./words";

/**
 * Saved reports and boards riding a shared link or a Results mail go to strangers, so each is carried only while its
 * fingerprint (its name and definition) is the one a person released. A report that names people never rides; one
 * that reads revenue or ads is a manager's to release.
 */

export const RIDE_LIMIT = 10;

/** A recipient or releaser can lose suite access while their local row still exists. */
export async function reportPerson(dbx: DbOrTx, id: string | null): Promise<User | null> {
  if (!id || !(await decideAccess(id)).allow) return null;
  const [user] = await dbx.select().from(users).where(eq(users.id, id)).limit(1);
  return user?.kind === "person" ? user : null;
}

export const partFp = (row: Pick<ReportRow, "name"> & Parameters<typeof reportFingerprint>[0]): string => createHash("sha256").update(`${row.name}\u0000${reportFingerprint(row)}`).digest("hex").slice(0, 32);
export const boardPartFp = (row: Pick<BoardRow, "name"> & Parameters<typeof boardFingerprint>[0]): string => createHash("sha256").update(`${row.name}\u0000${boardFingerprint(row)}`).digest("hex").slice(0, 32);

export function rideOf(r: ReportRow): { names: boolean; manager: boolean } {
  const q = questionOf(r);
  if ("error" in q) return { names: true, manager: true };
  return { names: namesPeople(q), manager: needsRevenueEye(q) };
}

export const boardReportIds = (b: Pick<BoardRow, "cards">): string[] => [...new Set(b.cards.map((c) => c.report_id).filter((id): id is string => !!id))];

/** With their own rights, or the refusal. */
export async function riderParts(dbx: DbOrTx, by: User, reportIds: readonly string[]): Promise<Refused | { parts: Record<string, RiderPart> }> {
  if (reportIds.length > RIDE_LIMIT) return { error: REPORT_REFUSE.rideTooMany };
  const parts: Record<string, RiderPart> = {};
  const report = async (id: string): Promise<Refused | null> => {
    const r = await openReport(dbx, by, id);
    if ("error" in r) return r;
    if (r.state !== "live") return { error: REPORT_REFUSE.archived };
    const ride = rideOf(r);
    if (ride.names) return { error: REPORT_REFUSE.rideNames };
    parts[id] = { fp: partFp(r), manager: ride.manager };
    return null;
  };
  for (const id of reportIds) {
    const no = await report(id);
    if (no) return no;
  }
  return { parts };
}

/** No rights: for the public draw and the send, which compare them with the released ones. */
export async function currentParts(dbx: DbOrTx, ids: readonly string[]): Promise<{ reports: Map<string, ReportRow>; boards: Map<string, BoardRow>; fps: Map<string, string> }> {
  const rIds = ids.filter((id) => id.startsWith("rpt_"));
  const bIds = ids.filter((id) => id.startsWith("brd_"));
  const [rs, bs] = await Promise.all([rIds.length ? dbx.select().from(reports).where(inArray(reports.id, rIds)) : [], bIds.length ? dbx.select().from(boards).where(inArray(boards.id, bIds)) : []]);
  const fps = new Map<string, string>();
  for (const r of rs) fps.set(r.id, partFp(r));
  for (const b of bs) fps.set(b.id, boardPartFp(b));
  return { reports: new Map(rs.map((r) => [r.id, r])), boards: new Map(bs.map((b) => [b.id, b])), fps };
}

export const addsManagerPart = (was: Readonly<Record<string, RiderPart>>, now: Readonly<Record<string, RiderPart>>): boolean => Object.entries(now).some(([id, p]) => p.manager && !was[id]?.manager);

export const partsNeedManager = (parts: Readonly<Record<string, RiderPart>> | null | undefined): boolean => Object.values(parts ?? {}).some((p) => p.manager);
