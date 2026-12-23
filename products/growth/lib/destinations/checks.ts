import type { DestinationKind } from "@/lib/db/schema/destinations";
import { knownTeamsHost, SLACK_HOST } from "./hosts";
import { DESTINATION_REFUSE } from "./words";

/**
 * A destination's address as it may be kept: the shape each kind allows, before the outbound guard resolves it and
 * the test post decides. Client-safe.
 */

export const ADDRESS_MAX = 2_000;
export const NAME_MAX = 80;

/** The practice receiver's host: with `DESTINATIONS_FAKE_DIR` set, a post to it is written to that folder (`./transport.ts`). */
export const PRACTICE_HOST = "practice.destination.invalid";

const SLACK_PATH = /^\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+$/;

export type AddressCheck = { ok: true; url: URL; warning: string | null } | { ok: false; error: string };

/** `practice` lets the practice receiver's host stand for any kind. */
export function checkAddress(kind: DestinationKind, raw: unknown, opts: { practice?: boolean } = {}): AddressCheck {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return { ok: false, error: DESTINATION_REFUSE.address };
  if (text.length > ADDRESS_MAX) return { ok: false, error: DESTINATION_REFUSE.tooLong };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: kind === "slack" ? DESTINATION_REFUSE.slack : DESTINATION_REFUSE.notHttps };
  }
  if (url.protocol !== "https:") return { ok: false, error: DESTINATION_REFUSE.notHttps };
  if (url.username || url.password) return { ok: false, error: DESTINATION_REFUSE.credentials };
  if (opts.practice && url.hostname === PRACTICE_HOST) return { ok: true, url, warning: null };
  if (kind === "slack") {
    if (url.hostname !== SLACK_HOST || url.port !== "" || !SLACK_PATH.test(url.pathname) || url.search || url.hash) return { ok: false, error: DESTINATION_REFUSE.slack };
    return { ok: true, url, warning: null };
  }
  if (kind === "webhook" && url.port !== "") return { ok: false, error: DESTINATION_REFUSE.port };
  if (kind === "teams" && !knownTeamsHost(url.hostname)) {
    return { ok: true, url, warning: `${url.hostname} is not a host Microsoft is known to use for Workflows. It is kept only if the test post arrives.` };
  }
  return { ok: true, url, warning: null };
}

/** A name as it may be kept, or null. */
export function cleanName(raw: unknown): string | null {
  const name = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  return name.length >= 1 && name.length <= NAME_MAX ? name : null;
}

/** Its host and its last four letters or digits. */
export function addressHint(url: URL): string {
  const tail = url.toString().replace(/[^A-Za-z0-9]/g, "").slice(-4);
  return `${url.hostname.slice(0, 100)}, ends ${tail}`;
}

export const secretHint = (secret: string): string => secret.slice(-4);
