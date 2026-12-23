import { createIdFactory } from "@codefox/shared/ids/index.ts";

/**
 * Prefixed ids, `idn_9f2k...`. In use: `org_`, `idn_`, `grt_`, `inv_`, `ses_`, `key_`, `aud_`, `evt_`
 * access-change events, `lnk_` product-account links, `sso_`, `llu_` LLM usage, `lrp_` LLM routing, `cod_`
 * PKCE codes, `asr_` assertion jtis, `dev_`, `clt_` CLI tokens, `ins_` install codes, `dir_`, `drl_`, `hn_`
 * hosted names.
 * The generated tail is [0-9a-z] only, which `HOME_ORG_ID`'s check relies on. `org_` ids may be hand-written
 * (`org_codefox`), hence the underscore it allows.
 */
export const newId: (prefix: string) => string = createIdFactory({ kind: "time-sortable" });
