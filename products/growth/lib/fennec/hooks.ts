import type { Tx } from "@/lib/db/client";
import type { FennecRecord } from "@/lib/db/schema";
import { outboundFennecHooks } from "@/lib/outbound/fennec-hooks";

/** Each runs in the transaction the page is applied in, so what it writes stands or falls with the page. */
export interface FennecMirrorChange {
  contactId: string;
  normalizedEmail: string;
  /** `before` null when they are new to the mirror, `after` null once gone. */
  before: FennecRecord | null;
  after: FennecRecord | null;
  archived: boolean;
  /** Fennec no longer has them. */
  gone: boolean;
}

export interface FennecMirrorHooks {
  changed?(tx: Tx, changes: readonly FennecMirrorChange[], now: Date): Promise<void>;
}

export const FENNEC_MIRROR_HOOKS: Readonly<Record<"outbound", FennecMirrorHooks>> = {
  outbound: outboundFennecHooks,
};

/** Its clock aside. */
export function recordMoved(before: FennecRecord | null, after: FennecRecord | null): boolean {
  if (!before || !after) return before !== after;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)].filter((k) => k !== "updatedAt"));
  return [...keys].some((k) => JSON.stringify((before as unknown as Record<string, unknown>)[k] ?? null) !== JSON.stringify((after as unknown as Record<string, unknown>)[k] ?? null));
}

export async function mirrorChanged(tx: Tx, changes: readonly FennecMirrorChange[], now: Date): Promise<void> {
  if (changes.length === 0) return;
  for (const hooks of Object.values(FENNEC_MIRROR_HOOKS)) await hooks.changed?.(tx, changes, now);
}
