/**
 * Client-safe: it builds an address and reads nothing. The place it names is checked by the door
 * (`lib/forms/show.ts`), never believed.
 */

export const SHOW_PATH = (key: string): string => `/api/public/forms/${encodeURIComponent(key)}/show`;

export interface ShowPlaceArgs {
  /** A live page's id (`pag_...`) whose live version has this form's block. */
  page?: string;
  /** A live blog post's id (`bpo_...`) that shows this form, or the blog's end of every post. */
  post?: string;
  /** A website's key (`sites.public_key`), with how its script drew the form. */
  site?: string;
  via?: "script" | "popup";
}

export interface ShowExtraArgs {
  /** A referrer's link token (`/r/<token>`'s). */
  ref?: string;
  /** The remembered browser's id (`_gv`), for a page on another address than Swift's own, where the cookie is not sent. */
  v?: string;
  /** The handle a click in one of Swift's own emails added to the address (`gk`). */
  k?: string;
  /** The page test's variant the page was drawn with (`ptv_...`). */
  variant?: string;
  /** The page's own address parameters to pass on: ad click ids, `utm_*`, and the form's address fields. */
  carry?: URLSearchParams | Record<string, string | undefined>;
}

/**
 * The names the door itself reads: a carried parameter of the page's own never stands in for one of them. `ref` is
 * not here: a referrer's link is a token the door checks, so any other value refers no one.
 */
const NAMED = new Set(["page", "post", "site", "via", "v", "k", "variant", "embed", "gc"]);

export function formShowAddress(formKey: string, place: ShowPlaceArgs = {}, extra: ShowExtraArgs = {}, baseUrl = ""): string {
  const q = new URLSearchParams();
  const carry = extra.carry instanceof URLSearchParams ? [...extra.carry.entries()] : Object.entries(extra.carry ?? {});
  for (const [k, v] of carry) if (v !== undefined && v !== "" && !NAMED.has(k)) q.set(k, v);
  for (const [k, v] of Object.entries({ page: place.page, post: place.post, site: place.site, via: place.via, ref: extra.ref, v: extra.v, k: extra.k, variant: extra.variant })) {
    if (v) q.set(k, v);
  }
  const query = q.toString();
  return `${baseUrl.replace(/\/+$/, "")}${SHOW_PATH(formKey)}${query ? `?${query}` : ""}`;
}
