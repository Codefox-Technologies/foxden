import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { Db } from "@/db/client";
import { publishDirective } from "./service";

/**
 * The newest directive for one target decides whether it is held, and a tool's newest `app.limit.set` is its
 * cap (or none, when it lifted it). Nothing here refuses a call: each product applies the directives itself.
 */

interface DirectiveRow {
  kind: string;
  app: string;
  cursor: string;
  keyRef: string | null;
  identityRef: string | null;
  tool: string | null;
  callsPerDay: number | null;
  reason: string | null;
  publishedAt: Date;
}

export type RuleKind = "connection" | "person" | "tool" | "cap";

export interface StandingRule {
  kind: RuleKind;
  app: string;
  target: string;
  /** Only for a cap. */
  callsPerDay: number | null;
  reason: string | null;
  since: Date;
}

const FAMILY: Record<string, { kind: RuleKind; on: boolean } | undefined> = {
  "key.disable": { kind: "connection", on: true },
  "key.enable": { kind: "connection", on: false },
  "identity.disable": { kind: "person", on: true },
  "identity.enable": { kind: "person", on: false },
  "tool.disable": { kind: "tool", on: true },
  "tool.enable": { kind: "tool", on: false },
  "app.limit.set": { kind: "cap", on: true },
};

/** Newest first. Rows may come in any order; within one app the cursor orders them. */
export function standingRules(rows: readonly DirectiveRow[]): StandingRule[] {
  const newest = new Map<string, DirectiveRow>();
  for (const row of rows) {
    const family = FAMILY[row.kind];
    const target = row.keyRef ?? row.identityRef ?? row.tool;
    if (!family || !target) continue;
    const key = `${family.kind}\u0000${row.app}\u0000${target}`;
    const held = newest.get(key);
    if (!held || held.cursor < row.cursor) newest.set(key, row);
  }
  const rules: StandingRule[] = [];
  for (const row of newest.values()) {
    const family = FAMILY[row.kind]!;
    if (!family.on || (family.kind === "cap" && row.callsPerDay === null)) continue;
    rules.push({
      kind: family.kind,
      app: row.app,
      target: (row.keyRef ?? row.identityRef ?? row.tool)!,
      callsPerDay: family.kind === "cap" ? row.callsPerDay : null,
      reason: row.reason,
      since: row.publishedAt,
    });
  }
  return rules.sort((a, b) => b.since.getTime() - a.since.getTime());
}

/** The directive's contract and the table's check have the same number. */
export const DAILY_CAP_MAX = 1_000_000;

export const validDailyCap = (n: number | undefined): n is number => n !== undefined && Number.isInteger(n) && n >= 1 && n <= DAILY_CAP_MAX;

export interface Hold {
  kind: RuleKind;
  app: AppId;
  target: string;
  held: boolean;
  /** Per person. Only, and always, when a cap is held. */
  callsPerDay?: number;
  reason?: string;
  actorIdentityId: string;
}

/** The app applies it on its next poll, within a minute. A cap set again replaces the one in force. */
export async function setHold(db: Db, { kind, app, target, held, callsPerDay, reason, actorIdentityId }: Hold): Promise<void> {
  const base = { app, publishedBy: actorIdentityId };
  if (kind === "cap") {
    if (held && !validDailyCap(callsPerDay)) throw new Error("a daily cap needs a number of calls");
    await publishDirective(db, { ...base, kind: "app.limit.set", tool: target, callsPerDay: held ? callsPerDay ?? null : null, reason });
  } else if (kind === "connection") {
    await publishDirective(db, held ? { ...base, kind: "key.disable", keyRef: target, reason } : { ...base, kind: "key.enable", keyRef: target });
  } else if (kind === "person") {
    await publishDirective(db, held ? { ...base, kind: "identity.disable", identityRef: target, reason } : { ...base, kind: "identity.enable", identityRef: target });
  } else {
    await publishDirective(db, held ? { ...base, kind: "tool.disable", tool: target, reason } : { ...base, kind: "tool.enable", tool: target });
  }
}
