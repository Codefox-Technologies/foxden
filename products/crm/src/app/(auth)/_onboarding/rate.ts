import { rateLimit } from "@/lib/rate-limit";

/**
 * The setup and invitation links' rate limit, shared by their pages and their
 * submits: the sign-in form's 10 a minute per address, in a bucket of its own.
 */
export function onboardingAllowed(ip: string): boolean {
  return rateLimit(`onboarding:${ip}`, 10, 60_000);
}
