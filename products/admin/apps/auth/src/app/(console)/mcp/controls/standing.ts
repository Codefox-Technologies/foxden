/**
 * Which rules are in force now, folded from the published directives: the newest directive for one target decides.
 * A connection whose newest directive is `key.disable` is paused, one whose newest is `key.enable` is not; the same
 * for a person's assistant and a tool, and a tool's newest `app.limit.set` is its cap (or none, when it lifted it).
 *
 * The Rules page draws one action per rule from this: Resume for what is paused, Bring back for what is offline,
 * Remove the cap for what is capped. Nothing here decides a refusal: each product applies the directives itself.
 */

export interface DirectiveRow {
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
  /** The key id, the person's id in the product, or the tool name. */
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

/** Rules in force, newest first. Rows may come in any order; within one app the cursor orders them. */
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
