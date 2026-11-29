import { ALPHANUMERIC_ALPHABET, createIdFactory } from "@codefox/shared/ids/index.ts";

export const alphabet = ALPHANUMERIC_ALPHABET;

export type IdPrefix =
  | "usr" | "ses" | "key" | "job"
  | "frm" | "ver" | "rsp" | "ans" | "fil" | "dst" | "dlv" | "att" | "exp" | "aud"
  | "rcp" | "otp" | "rss" | "rev" | "ups" | "air" | "led" | "par" | "tpr" | "fnt"
  | "mco" // one MCP call event waiting in the audit outbox (migration 0011)
  | "hof" // a phone signature handoff (migration 0012)
  | "oac" // an MCP OAuth authorization code (migration 0013)
  | "ntf"; // one row of the admin shell's notification feed (migration 0017)

export const newId: (prefix: IdPrefix) => string = createIdFactory<IdPrefix>({ kind: "random", alphabet, length: 16 });
