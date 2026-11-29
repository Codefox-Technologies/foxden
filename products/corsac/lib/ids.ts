import { ALPHANUMERIC_ALPHABET, createIdFactory } from "@codefox/shared/ids/index.ts";

export const alphabet = ALPHANUMERIC_ALPHABET;

export type IdPrefix =
  | "usr" | "ses" | "doc" | "rcp" | "fld" | "evt" | "job"
  | "key" | "wbh" | "dlv" | "crt" | "art" | "anc" | "otp" | "inv" | "prt" | "acc"
  | "ntf" // an in-app notification feed row (migration 0020)
  | "cnt" // a saved address-book contact (migration 0014)
  | "shr" // a per-document share grant, by email (migration 0018)
  | "sid" // a remembered signature identity (migration 0011)
  | "hof" // a phone signing handoff (migration 0012)
  | "oac" // an OAuth authorization code for the MCP connector (migration 0017)
  | "bbt" // a bulk send batch (migration 0030)
  | "aev" // an admin event: an agent made, a key minted for one, documents handed over (migration 0033)
  | "lgr" // a Vulpes Library room's grant on one sealed PDF (migration 0034)
  | "mco" // one MCP call event waiting in the audit outbox (migration 0021)
  | "soe"; // one suite event waiting in the suite event outbox (migration 0036)

export const newId: (prefix: IdPrefix) => string = createIdFactory<IdPrefix>({ kind: "random", alphabet, length: 16 });
