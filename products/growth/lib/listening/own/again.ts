/**
 * Only a direct Bluesky, Mastodon or LinkedIn account's reader reads one item afresh. Pure, so the inbox need not
 * load a reader.
 */
export const canReadAgain = (route: string | null | undefined, network: string | null | undefined): boolean =>
  route === "direct" && (network === "bluesky" || network === "mastodon" || network === "linkedin");
