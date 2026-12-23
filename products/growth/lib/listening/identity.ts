/**
 * Which post something is, the same whichever source heard it, so one post heard twice is one row and the company's
 * own words are known on every source. `author_key` is `<network or source>:<stable id>`: Bluesky's by DID,
 * Mastodon's by full acct. A post's `remote_id` is Bluesky's AT URI, Mastodon's status `uri` (the same on every
 * server), else the network's own id. Pure.
 */

export function fullAcct(acct: string, server: string | null | undefined): string {
  const bare = acct.trim().replace(/^@/u, "").toLowerCase();
  return bare.includes("@") || !server ? bare : `${bare}@${server.trim().toLowerCase()}`;
}

/** The same LinkedIn slug can arrive with a page connection or a provider's author. */
export function linkedinSlug(url: string | null) {
  return /^https:\/\/(?:[\w-]+\.)?linkedin\.com\/(?:in|company)\/([\w-]+)(?:[/?#]|$)/i.exec(url ?? "")?.[1]?.toLowerCase();
}

/** Its own words coming back are never stored as a mention. */
export function authorKeyOfAccount(a: { network: string; remoteId: string; handle: string; server: string | null; route?: string; config?: Record<string, unknown> }): string {
  if (a.network === "mastodon") return `mastodon:${fullAcct(a.handle, a.server)}`;
  // The posting service's own id: on its network it is its user id there, else its handle.
  if (a.route === "service") return `${a.network}:${typeof a.config?.platformUserId === "string" ? a.config.platformUserId : a.handle.replace(/^@/u, "").toLowerCase()}`;
  return `${a.network}:${a.remoteId}`;
}
