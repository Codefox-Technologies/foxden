import type { homeChecks } from "@/lib/db/schema";
import type { StartStep } from "./start";

export type LastCheck = typeof homeChecks.$inferSelect;
export type Answers = Map<string, LastCheck>;

export interface Connection {
  id: string;
  status: "Connected" | "Not connected yet" | "Not working" | "Set, not checked" | "Paused" | "Not answering";
  checkedAt: string | null;
  finding: string;
  optional?: boolean;
  canCheck?: boolean;
  incompleteAt?: string;
  askedAt?: string;
  since?: Date;
}

export function missing(finding: string): Connection {
  return { id: "", status: "Not connected yet", checkedAt: null, finding };
}

export function result(id: string, at: Date | null, ok: boolean | null, finding: string): Connection {
  return {
    id, finding, checkedAt: at?.toISOString() ?? null,
    status: ok === false ? "Not working" : ok && at ? "Connected" : "Not connected yet",
  };
}

/** Reserved for connections without a probe. */
export function unverified(id: string, finding: string): Connection {
  return { id, finding, checkedAt: null, status: "Set, not checked", canCheck: false };
}

export function incomplete(connection: Connection, at: Date | null | undefined): Connection {
  if (at && Number.isFinite(at.getTime()) && (!connection.incompleteAt || at > new Date(connection.incompleteAt)) &&
    (!connection.checkedAt || at > new Date(connection.checkedAt)) && (!connection.since || at >= connection.since)) {
    connection.incompleteAt = at.toISOString();
  }
  return connection;
}

export function broken(step: StartStep) {
  return !step.optional && step.connections?.some((c) => !c.optional && c.status === "Not working");
}

/** Lack of a probe does not prevent setup. Only the connections the company actually uses count. */
export function connectedStep(step: Omit<StartStep, "done">, connections: Connection[]): StartStep {
  const needed = connections.filter((c) => !c.optional);
  return {
    ...step,
    connections: connections.length ? connections : [missing("")],
    done: needed.length > 0 && needed.every((c) => c.status === "Connected" || c.status === "Set, not checked"),
  };
}

export function domainResult(d: {
  id: string; domain: string; status: string; checkedAt: Date | null;
  checks: { spf: { state: string }; dkim: { state: string }; dmarc: { state: string }; mx?: { state: string } } | null;
}) {
  const failed = d.checks && (["mx", "spf", "dkim", "dmarc"] as const).filter((key) => {
    const record = d.checks?.[key];
    return record && record.state !== "pass";
  }).map((k) => k.toUpperCase()).join(", ");
  const passing = d.status === "passing" && !!d.checkedAt;
  return result(d.id, d.checkedAt, passing ? true : d.status === "failing" ? false : null,
    passing ? `${d.domain} passed its checks.` : d.status === "failing"
      ? `${d.domain} failed its ${failed || "DNS"} check. Add or correct the records shown on the domain.`
      : `Check the records for ${d.domain}.`);
}
