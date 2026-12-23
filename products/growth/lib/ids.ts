import { ALPHANUMERIC_ALPHABET, createIdFactory } from "@codefox/shared/ids/index.ts";

/**
 * Each row kind's id prefix. A table that mints its own ids adds its prefix here, never one already taken. `lnk` is a
 * campaign's tracked link, `shl` a short link.
 */
export type IdPrefix =
  | "job" | "usr" | "inv" | "aud" | "ntf" | "mco" | "con" | "top" | "cev" | "imp" | "seg" | "dom" | "snd" | "tst" | "tpl" | "img" | "cmp" | "lnk" | "frm" | "fsu" | "chg" | "fch"
  | "jny" | "jvr" | "jen"
  | "pag" | "pgv" | "pdm" | "shl"
  | "sdr" | "srt" | "srn"
  | "sac" | "scl" | "pst" | "psr"
  | "svy" | "ans" | "rvs" | "tsm" | "rfp" | "rfl"
  | "wch" | "mnt" | "inn" | "rpl" | "alr" | "alf" | "lfd" | "ljr" | "lth"
  | "sit" | "chn" | "chr" | "cpn" | "cst"
  | "bpo" | "bpv" | "bct" | "bch" | "gde" | "gdf" | "grq" | "gch" | "ste" | "sch"
  | "ape" | "acl" | "apa" | "acn" | "aac" | "adn" | "adr" | "acv" | "aev" | "acm"
  | "efd"
  | "msv" | "mbx" | "brp" | "dmr"
  | "psn" | "ptp" | "ptg" | "pnt" | "psl" | "prp" | "pim" | "pfd"
  | "jft" | "dse"
  | "dst" | "dpo"
  | "gol" | "fnl" | "svw" | "rnt" | "rsh" | "rrp" | "rrr"
  | "smv" | "spr" | "sgp" | "sth"
  | "ssv" | "svc" | "swa" | "psa" | "ssm"
  | "odm" | "obx" | "rgr" | "fit" | "prs" | "rsn" | "seq" | "sqv" | "enr" | "esr" | "oms" | "chp"
  | "cap" | "cak"
  | "vid" | "sdc"
  | "wpg"
  | "ptt" | "ptv" | "smn"
  | "ctl"
  | "jst"
  | "rpt" | "brd" | "rlk"
  | "pln" | "tsk" | "tkn" | "num" | "pth" | "ptm" | "plc";

export const newId: (prefix: IdPrefix) => string = createIdFactory<IdPrefix>({ kind: "random", alphabet: ALPHANUMERIC_ALPHABET, length: 16 });
