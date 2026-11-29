import { fennecPampasResponsePath } from "@codefox/shared/contracts/fennec-find.ts";

/**
 * The address of Fennec's find page for one response, on Fennec's origin, or null.
 * Pampas cannot know the lead's id (Fennec files it after answering the webhook),
 * so Fennec resolves it when a person clicks. Null without an origin, and for an
 * id the shared path refuses.
 */
export function fennecResponseHref(origin: string | null, responseId: string): string | null {
  if (!origin) return null;
  const path = fennecPampasResponsePath(responseId);
  return path ? `${origin}${path}` : null;
}

/** True when one of the response's deliveries filed it with Fennec: a submit that was delivered. */
export function deliveredToFennec(deliveries: ReadonlyArray<{ destinationType: string; event: string; status: string }>): boolean {
  return deliveries.some((d) => d.destinationType === "fennec" && d.event === "response.submitted" && d.status === "delivered");
}
