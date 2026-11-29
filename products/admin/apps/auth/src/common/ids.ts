import { createIdFactory } from "@codefox/shared/ids/index.ts";

/**
 * Prefixed, sortable-enough, URL-safe ids: `idn_9f2k...`.
 * Prefix makes ids self-describing in logs and payloads.
 *
 * Prefixes in use here: `org_` organizations, `idn_` identities,
 * `grt_` grants, `inv_` invitations, `ses_` console sessions,
 * `key_` signing keys, `aud_` audit rows, `evt_` access-change events,
 * `lnk_` identity ⇄ product-account links, `sso_` provider subject links,
 * `llu_` LLM gateway usage rows, `lrp_` LLM routing policy rows,
 * `cod_` PKCE authorization codes, `asr_` assertion jtis,
 * `dev_` device-grant requests, `clt_` CLI tokens,
 * `ins_` CLI install codes, `dir_` directory connections, `drl_` directory rules,
 * `hn_` hosted names.
 *
 * The generated tail is [0-9a-z] only, so every id matches `^<prefix>_[a-z0-9]+$`
 * — which is what lets `HOME_ORG_ID`'s `^org_[a-z0-9_]+$` check be a real
 * constraint rather than a formality. `org_` ids may also be hand-written from
 * a slug (`org_codefox`), hence the underscore in that pattern.
 */
export const newId: (prefix: string) => string = createIdFactory({ kind: "time-sortable" });

/**
 * Organization ids are the one id shape a human writes: they go in env
 * (`HOME_ORG_ID`), in runbooks, and in the console URL. Deriving them from a
 * slug keeps them readable and keeps them inside `^org_[a-z0-9_]+$`.
 *
 * Throws on a slug that normalizes to nothing rather than returning `org_` —
 * an empty org id would compare equal to a truncated one.
 */
export function orgIdFromSlug(slug: string): string {
  const normalized = slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!normalized) throw new Error("org slug must contain at least one alphanumeric character");
  return `org_${normalized}`;
}
