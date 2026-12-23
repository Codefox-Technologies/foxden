import type { TriggerKind } from "../definition";

/**
 * Each reads rows Growth already keeps of what that product told it, so none asks the suite for anything new.
 * Client-safe.
 */
export const SUITE_TRIGGERS = {
  meeting_booked: { product: "arctic", app: "recall", name: "Arctic", when: "someone books a meeting in Arctic" },
  call_wrapped: { product: "cape", app: "cape", name: "Cape", when: "a call is wrapped up in Cape" },
  release_signed: { product: "corsac", app: "corsac", name: "Corsac", when: "someone signs a release in Corsac" },
} as const satisfies Partial<Record<TriggerKind, { product: "arctic" | "cape" | "corsac"; app: string; name: string; when: string }>>;

export type SuiteTriggerKind = keyof typeof SUITE_TRIGGERS;
export type SuiteProduct = (typeof SUITE_TRIGGERS)[SuiteTriggerKind]["product"];
export type SuiteTriggerLinks = Record<SuiteProduct, boolean>;

export const suiteTriggerOffered = (kind: TriggerKind, links: SuiteTriggerLinks | null | undefined): boolean => {
  const suite = (SUITE_TRIGGERS as Partial<Record<TriggerKind, { product: SuiteProduct }>>)[kind];
  return !suite || links?.[suite.product] === true;
};

/** The product whose own mark a trigger wears (its registry id), or null for a trigger of Growth's own. */
export const triggerProduct = (kind: TriggerKind): string | null =>
  kind === "deal_stage" ? "fennec" : ((SUITE_TRIGGERS as Partial<Record<TriggerKind, { app: string }>>)[kind]?.app ?? null);
