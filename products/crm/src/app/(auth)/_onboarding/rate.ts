import { rateLimit } from "@/lib/rate-limit";

/** 10 a minute per address, in a bucket of its own. */
export function onboardingAllowed(ip: string): boolean {
  return rateLimit(`onboarding:${ip}`, 10, 60_000);
}
