import { eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import type { Db, DbOrTx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { percentOf } from "./words";

/**
 * The pace's default, 8 a second, sits under Resend's default limit of 10 requests a second, so a test a member sends
 * while a campaign runs still fits. The self-pause reads only once a send has handed over `PAUSE_SAMPLE` messages
 * since it started or was last resumed: before that, a few early bounces are noise.
 */
export const PACE = { min: 1, max: 1000, default: 8 } as const;
export const PAUSE_SAMPLE = 500;
/** The shares, in basis points (500 is 5%). */
export const BOUNCE_BP = { min: 10, max: 5000, default: 500 } as const;
export const COMPLAINT_BP = { min: 1, max: 1000, default: 30 } as const;
export const SOFT_IN_ROW = { min: 0, max: 20, default: 3 } as const;

export interface SendingLimits {
  ratePerSecond: number;
  bounceBp: number;
  complaintBp: number;
  softBouncesInRow: number;
}

export function overThreshold(rates: { handed: number; hardBounces: number; complaints: number }, limits: Pick<SendingLimits, "bounceBp" | "complaintBp">): "bounces" | "complaints" | null {
  if (rates.handed < PAUSE_SAMPLE) return null;
  if (rates.hardBounces * 10_000 > limits.bounceBp * rates.handed) return "bounces";
  if (rates.complaints * 10_000 > limits.complaintBp * rates.handed) return "complaints";
  return null;
}

export async function sendingLimits(dbx: DbOrTx): Promise<SendingLimits> {
  const [row] = await dbx
    .select({ ratePerSecond: instanceSettings.sendRatePerSecond, bounceBp: instanceSettings.pauseBounceBp, complaintBp: instanceSettings.pauseComplaintBp, softBouncesInRow: instanceSettings.softBouncesInRow })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, "default"))
    .limit(1);
  return row ?? { ratePerSecond: PACE.default, bounceBp: BOUNCE_BP.default, complaintBp: COMPLAINT_BP.default, softBouncesInRow: SOFT_IN_ROW.default };
}

export const LIMITS_REFUSE = `Only a person who can manage ${HEAD.name} can change how fast emails send or when they pause themselves.`;

export const SOFT_LOOSER_BY_TOOL =
  "While what assistants ask waits for a person, a tool cannot raise or turn off how many soft bounces in a row stop an address: a person chooses it on Settings, Sending.";

function numberOf(raw: unknown): number {
  if (typeof raw === "number") return raw;
  if (typeof raw !== "string" || raw.trim() === "") return Number.NaN;
  return Number(raw.replace(/[\s,%]/g, ""));
}

/**
 * The two shares are given as percentages ("5", "0.3"). While the hold is on, a tool may lower the soft bounce rule
 * but not raise it or turn it off: what lets more mail leave is a person's.
 */
export async function setSendingLimits(
  db: Db,
  by: User,
  input: { ratePerSecond?: unknown; bouncePercent?: unknown; complaintPercent?: unknown; softBouncesInRow?: unknown },
  via: Via = "screen",
): Promise<Refused | SendingLimits & { changed: boolean }> {
  if (!canManage(by)) return { error: LIMITS_REFUSE };
  const set: Partial<typeof instanceSettings.$inferInsert> = {};
  if (input.ratePerSecond !== undefined) {
    const rate = numberOf(input.ratePerSecond);
    if (!Number.isInteger(rate) || rate < PACE.min || rate > PACE.max) return { error: `The pace is a whole number of messages a second, from ${PACE.min} to ${PACE.max}.` };
    set.sendRatePerSecond = rate;
  }
  const share = (raw: unknown, range: { min: number; max: number }, what: string): number | Refused => {
    const percent = numberOf(raw);
    const bp = Math.round(percent * 100);
    if (!Number.isFinite(percent) || bp < range.min || bp > range.max) return { error: `${what} is a percentage from ${percentOf(range.min)} to ${percentOf(range.max)}.` };
    return bp;
  };
  if (input.bouncePercent !== undefined) {
    const bp = share(input.bouncePercent, BOUNCE_BP, "The bounce share a send pauses at");
    if (typeof bp !== "number") return bp;
    set.pauseBounceBp = bp;
  }
  if (input.complaintPercent !== undefined) {
    const bp = share(input.complaintPercent, COMPLAINT_BP, "The complaint share a send pauses at");
    if (typeof bp !== "number") return bp;
    set.pauseComplaintBp = bp;
  }
  if (input.softBouncesInRow !== undefined) {
    const n = numberOf(input.softBouncesInRow);
    if (!Number.isInteger(n) || n < SOFT_IN_ROW.min || n > SOFT_IN_ROW.max) return { error: `Soft bounces in a row is a whole number from ${SOFT_IN_ROW.min} (never) to ${SOFT_IN_ROW.max}.` };
    set.softBouncesInRow = n;
  }
  return db.transaction(async (tx) => {
    const was = await sendingLimits(tx);
    // More soft bounces before an address stops, or never (0), lets more mail go to an address that keeps failing.
    const soft = set.softBouncesInRow;
    const looser = soft !== undefined && was.softBouncesInRow !== 0 && (soft === 0 || soft > was.softBouncesInRow);
    if (looser && (await mustAsk(tx, by, via))) return { error: SOFT_LOOSER_BY_TOOL };
    const changes = Object.entries(set).filter(([k, v]) => {
      const key = k === "sendRatePerSecond" ? "ratePerSecond" : k === "pauseBounceBp" ? "bounceBp" : k === "softBouncesInRow" ? "softBouncesInRow" : "complaintBp";
      return was[key as keyof SendingLimits] !== v;
    });
    if (changes.length === 0) return { ...was, changed: false };
    await tx.update(instanceSettings).set({ ...Object.fromEntries(changes), updatedAt: new Date() }).where(eq(instanceSettings.id, "default"));
    const now = await sendingLimits(tx);
    await writeAudit(tx, {
      actor: { type: "user", id: by.id },
      action: "mail.sending_limits_changed",
      targetType: "settings",
      meta: { rate: now.ratePerSecond, bounce_bp: now.bounceBp, complaint_bp: now.complaintBp, soft_in_row: now.softBouncesInRow },
    });
    return { ...now, changed: true };
  });
}
