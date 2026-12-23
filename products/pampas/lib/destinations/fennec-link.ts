import { fennecPampasResponsePath } from "@codefox/shared/contracts/fennec-find.ts";

export function fennecResponseHref(origin: string | null, responseId: string): string | null {
  if (!origin) return null;
  const path = fennecPampasResponsePath(responseId);
  return path ? `${origin}${path}` : null;
}

/** True when one of the response's deliveries filed it with Fennec: a submit that was delivered. */
export function deliveredToFennec(deliveries: ReadonlyArray<{ destinationType: string; event: string; status: string }>): boolean {
  return deliveries.some((d) => d.destinationType === "fennec" && d.event === "response.submitted" && d.status === "delivered");
}
