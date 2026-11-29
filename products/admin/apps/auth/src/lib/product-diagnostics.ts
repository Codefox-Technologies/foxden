import type { AppMirror } from "@/modules/mirror/service";

/** Feed cursors are global sequence positions, not per-product event counts. */
export function accessSync(mirror: AppMirror | null | undefined, head = "0") {
  if (mirror?.status !== "ok" || !mirror.feedCursor || !/^\d+$/.test(mirror.feedCursor) || !/^\d+$/.test(head)) {
    return { state: "unknown" as const, label: "Not reported", detail: "A successful connection and a reported access cursor are needed to verify sync." };
  }
  const lag = BigInt(head) - BigInt(mirror.feedCursor);
  return lag > 0n
    ? { state: "pending" as const, label: "Sync pending", detail: `${lag.toString()} cursor positions behind Admin. Access changes may still be applying.` }
    : { state: "current" as const, label: "Up to date", detail: "The product has read the latest access changes reported by Admin." };
}

export function enforcementLabel(mode: string | null | undefined): string {
  if (mode === "enforce") return "Enforcing access";
  if (mode === "shadow") return "Observation only";
  return mode ? `Reported mode: ${mode}` : "Not reported";
}
