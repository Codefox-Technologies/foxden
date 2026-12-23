import type { SupervisionModeName, VoiceDriver } from "@/lib/driver/types";

/** No database here. */
export type SupervisionAvailability = "yes" | "unproven" | "unsupported";

let assumeProven = false;
/** Test seam (`CAPE_TEST_ONLY_ASSUME_SUPERVISION`), refused in production: an `"unknown"` mode behaves as proven. */
export function configureSupervision(next: { assumeProven: boolean }): void { assumeProven = next.assumeProven; }
export function supervisionSwitches(e: { CAPE_TEST_ONLY_ASSUME_SUPERVISION?: "1" }, nodeEnv: string | undefined) {
  if (e.CAPE_TEST_ONLY_ASSUME_SUPERVISION && nodeEnv === "production")
    throw new Error("CAPE_TEST_ONLY_ASSUME_SUPERVISION is a test seam: never in production");
  return { assumeProven: e.CAPE_TEST_ONLY_ASSUME_SUPERVISION === "1" };
}
/** No evidence = no. `"no"` is never switched on by the test seam. */
export function availabilityOn(mode: SupervisionModeName, driver: Pick<VoiceDriver, "supervises">): SupervisionAvailability {
  const c = driver.supervises[mode];
  if (c === "no") return "unsupported";
  if (c !== "unknown") return "yes";
  return assumeProven ? "yes" : "unproven";
}

export function memberSetMatches(p: { muted?: boolean; coaching?: boolean; coachingCallSid?: string | null }, effect: Record<string, unknown>,
  coachCallSid: string | null): boolean {
  if (p.muted !== (effect.muted === true)) return false;
  if ((p.coaching ?? false) !== (effect.coaching === true)) return false;
  return effect.coaching !== true || (!!coachCallSid && p.coachingCallSid === coachCallSid);
}
