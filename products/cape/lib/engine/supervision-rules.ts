import type { SupervisionModeName, VoiceDriver } from "@/lib/driver/types";

/**
 * Stage 5e (plan 04 Phase 4; `05` v3 SV-2): the pure rules of supervision, apart from the engine's decisions
 * (`./supervise.ts`) so the console-free halves are testable without a database — what each mode rests on, the
 * test seam, and what a participant read must show before a mode counts as applied.
 */
export type SupervisionAvailability = "yes" | "unproven" | "unsupported";

let assumeProven = false;
/** Test seam (`CAPE_TEST_ONLY_ASSUME_SUPERVISION`), refused in production: an `"unknown"` mode behaves as proven. */
export function configureSupervision(next: { assumeProven: boolean }): void { assumeProven = next.assumeProven; }
export function supervisionSwitches(e: { CAPE_TEST_ONLY_ASSUME_SUPERVISION?: "1" }, nodeEnv: string | undefined) {
  if (e.CAPE_TEST_ONLY_ASSUME_SUPERVISION && nodeEnv === "production")
    throw new Error("CAPE_TEST_ONLY_ASSUME_SUPERVISION is a test seam: never in production");
  return { assumeProven: e.CAPE_TEST_ONLY_ASSUME_SUPERVISION === "1" };
}
/** PRODUCT.md rule 4: no evidence = no. `"no"` (Twilio, ruling 18) is never switched on by the seam. */
export function availabilityOn(mode: SupervisionModeName, driver: Pick<VoiceDriver, "supervises">): SupervisionAvailability {
  const c = driver.supervises[mode];
  if (c === "no") return "unsupported";
  if (c !== "unknown") return "yes";
  return assumeProven ? "yes" : "unproven";
}

/** What a participant read must show for a `member.set` to be proven (`coachCallSid`: the coached agent's provider CallSid). */
export function memberSetMatches(p: { muted?: boolean; coaching?: boolean; coachingCallSid?: string | null }, effect: Record<string, unknown>,
  coachCallSid: string | null): boolean {
  if (p.muted !== (effect.muted === true)) return false;
  if ((p.coaching ?? false) !== (effect.coaching === true)) return false;
  return effect.coaching !== true || (!!coachCallSid && p.coachingCallSid === coachCallSid);
}
