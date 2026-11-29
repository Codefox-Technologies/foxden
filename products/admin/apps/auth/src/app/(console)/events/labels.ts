import type { AppId } from "@codefox/shared/contracts/events.ts";
import { SUITE_EVENT_PRODUCTS, SUITE_EVENT_TYPES, type SuiteEventType } from "@codefox/shared/contracts/suite-events.ts";
import { productName } from "@/lib/workspace-products";

/**
 * Whether the product an event comes from is installed here. An event names its source by the product's event
 * prefix (`arctic.meeting.ended`), which `SUITE_EVENT_PRODUCTS` maps to the app id the rest of the console uses.
 */
export function eventSourceInstalled(source: string, installed: readonly AppId[]): boolean {
  const app = (SUITE_EVENT_PRODUCTS as Record<string, AppId>)[source];
  return app !== undefined && installed.includes(app);
}

/** The name of the product an event comes from, by its event prefix: `arctic` is the product the rest of the console calls by its own name. A prefix nobody maps is shown as it is. */
export function eventSourceName(source: string): string {
  const app = (SUITE_EVENT_PRODUCTS as Record<string, AppId>)[source];
  return app === undefined ? source : productName(app);
}

/** The events a destination can be sent on this server: those of the products it has. One that is not installed cannot happen. */
export function eventTypesFor(installed: readonly AppId[]): SuiteEventType[] {
  return SUITE_EVENT_TYPES.filter((type) => eventSourceInstalled(type.split(".")[0]!, installed));
}

/**
 * What a subscription's type filter means, as the Events page says it. An operator's row with no types hears
 * every type; a suite product's own row (0042) hears exactly what it asked for, so with none it hears nothing.
 */
export function subscriptionTypesLabel(s: { types: readonly string[]; app: string | null }): string {
  if (s.types.length > 0) return s.types.join(", ");
  return s.app ? "None" : "All events";
}
