import { ALPHANUMERIC_ALPHABET, createIdFactory } from "@codefox/shared/ids/index.ts";

export const alphabet = ALPHANUMERIC_ALPHABET;

type IdPrefix =
  | "usr" | "ses" | "doc" | "rcp" | "fld" | "evt" | "job"
  | "key" | "wbh" | "dlv" | "crt" | "art" | "anc" | "otp" | "inv" | "prt" | "acc"
  | "ntf" // a seeded playground notice (the suite inbox mints its own ids)
  | "cnt" // a saved address-book contact
  | "shr" // a per-document share grant
  | "sid" // a remembered signature identity
  | "hof" // a phone signing handoff
  | "bbt" // a bulk send batch
  | "aev" // an admin event
  | "lgr" // a Vulpes Library room's grant on one sealed PDF
  | "mco" // one MCP call event waiting in the audit outbox
  | "soe"; // one suite event waiting in the suite event outbox

export const newId: (prefix: IdPrefix) => string = createIdFactory<IdPrefix>({ kind: "random", alphabet, length: 16 });
