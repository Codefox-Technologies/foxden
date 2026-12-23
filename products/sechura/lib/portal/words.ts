/**
 * Pure. Each word unset is the portal's own. Plain text only: the emails escape it, and no word can carry
 * a link of its own.
 * portal: what the portal is called
 * invite: the invitation's own paragraph; the link, how long it lasts and "ignore this" stay the portal's
 * signoff: a closing paragraph on every email to a client
 */
export interface PortalWordsSetting { portal?: string; invite?: string; signoff?: string }

export const PORTAL_WORD_LIMITS = { portal: 40, invite: 1000, signoff: 500 } as const;

export const portalTitle = (w: PortalWordsSetting | null | undefined) => w?.portal ?? "Client portal";
/** "your client portal" */
export const portalInSentence = (w: PortalWordsSetting | null | undefined) => w?.portal ?? "client portal";
/** "open it in your portal" */
export const portalShort = (w: PortalWordsSetting | null | undefined) => w?.portal ?? "portal";

/** No control characters but line breaks. */
// eslint-disable-next-line no-control-regex
export const hasControl = (s: string, lines: boolean) => (lines ? /[\u0000-\u0009\u000b-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(s);
