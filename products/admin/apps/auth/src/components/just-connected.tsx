"use client";

import { useEffect, useState, type ReactNode } from "react";
import { safeLocal } from "@brand/react/storage";

const KEY = "admin:connections-seen";
const NEW_FOR_MS = 10 * 60_000;

/** By its id; 0 for one that already worked at the first look. */
type Seen = Record<string, number>;

function read(): Seen | null {
  try {
    const kept = JSON.parse(safeLocal.get(KEY) ?? "null") as unknown;
    return kept && typeof kept === "object" ? (kept as Seen) : null;
  } catch {
    return null;
  }
}

/** The first look has nothing to compare with, so nothing on it is new. */
function see(working: readonly string[]): Seen {
  const known = read();
  const now = known ? Date.now() : 0;
  const next = { ...Object.fromEntries(working.map((id) => [id, now])), ...known };
  safeLocal.set(KEY, JSON.stringify(next));
  return next;
}

/**
 * Kept in the browser, since connecting restarts the apps and Admin with them, and the page that comes back
 * still has to know what changed.
 */
export function PairRow({ pair, working, children }: { pair: string; working: readonly string[]; children: ReactNode }) {
  const [fresh, setFresh] = useState(false);
  const all = working.join(" ");
  useEffect(() => {
    const ids = all ? all.split(" ") : [];
    const since = see(ids)[pair];
    setFresh(ids.includes(pair) && !!since && Date.now() - since < NEW_FOR_MS);
  }, [pair, all]);
  return <li data-just-joined={fresh || undefined}>{children}</li>;
}
