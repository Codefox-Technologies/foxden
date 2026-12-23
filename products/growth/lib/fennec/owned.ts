import { fennecPeer } from "@/lib/config/env";
import type { FennecRecord } from "@/lib/db/schema";
import { managedInFennec } from "./words";

/** While it mirrors the contact. Its archive is Fennec's too, and its erase. */
export const FENNEC_OWNED = ["email", "firstName", "lastName", "company"] as const;

type Mirrored = { managedBy: string; fennecContactId: string | null; fennecRecord: FennecRecord | null };

export const isMirrored = (c: Pick<Mirrored, "managedBy">): boolean => c.managedBy === "fennec";

/** Only ever on Fennec's own origin, whatever the answer said. Null when the link is off. */
export function fennecUrlOf(c: Pick<Mirrored, "fennecContactId" | "fennecRecord">): string | null {
  const origin = fennecPeer()?.origin ?? null;
  const fallback = origin && c.fennecContactId ? `${origin}/contacts/${encodeURIComponent(c.fennecContactId)}` : origin;
  const given = c.fennecRecord?.url ?? null;
  if (!given || !origin) return fallback;
  try {
    return new URL(given).origin === new URL(origin).origin ? given : fallback;
  } catch {
    return fallback;
  }
}

export const refuseManaged = (c: Pick<Mirrored, "fennecContactId" | "fennecRecord">): { error: string } => ({ error: managedInFennec(fennecUrlOf(c)) });
