import type { DirectoryProvider } from "@codefox/shared/directory/types.ts";

/**
 * What the Company directory page says for a provider this server is not set up for yet. Google and Microsoft are
 * set once for the whole suite on Server, Connections: the "Set up" button on each card opens the form that saves
 * the client. That button is drawn only while the server offers the operation to this viewer (`suite-set`), so the
 * page leads there only then. Otherwise a link would land on a card with no button, and the person would come
 * straight back here: the page says who can set it instead. It used to print a command to copy, which the console
 * no longer asks of anyone.
 */

const NAMES: Record<DirectoryProvider, string> = { entra: "Microsoft", google: "Google" };

/** The provider's card on Server, Connections. */
export function connectionsHref(provider: DirectoryProvider): string {
  return `/server/connections#${provider === "entra" ? "microsoft" : "google"}`;
}

/**
 * Whether Connections can finish the setup for this viewer: an Owner outside the demo, on a server whose control
 * service answers and offers `suite-set` (the same test Connections uses to draw its button).
 */
export function connectionsCanSetUp(maySetUp: boolean, control: { state: string; info: { ops: readonly string[] } | null }): boolean {
  return maySetUp && control.state === "on" && (control.info?.ops.includes("suite-set") ?? false);
}

/** The one sentence above the button, or alone when there is no button to offer. */
export function setUpFirst(provider: DirectoryProvider, canSetUp = true): string {
  return canSetUp
    ? `${NAMES[provider]} is not set up on this server yet. Set it up on Connections, then come back to connect your directory.`
    : `${NAMES[provider]} is not set up on this server yet. An Owner sets it up on Connections while the server lets Admin change it.`;
}

/** The button's words. */
export function setUpLabel(provider: DirectoryProvider): string {
  return `Set up ${NAMES[provider]}`;
}
