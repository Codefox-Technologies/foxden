// Which connectors this instance may use at all.
//
// Culpeo's channels and staff surfaces each already have their own configuration — Slack has a per-inbox delivery
// setting and a pasted bot token, WhatsApp has a phone number id and an access token — and that configuration is
// what actually turns one on. This flag sits in front of all of it, and answers a different question: may an
// administrator configure this connector on this box in the first place?
//
// It exists for two reasons that the per-connector settings cannot serve:
//
//  - An operator who must be able to say a channel is impossible here, not merely unconfigured. "WhatsApp is off in
//    the environment" is an answer to an auditor; "nobody has pasted a token yet" is not.
//  - Shipping a channel dark. A connector that is built but not yet proven on a real account can land in the image
//    with its name left out of the default, and no install gains a surface its operator never asked for.
//
// Deliberately NOT a gate on anything already live: `slack` is in the default because Slack shipped in October and
// two installs carry real threads, and a flag that silently removed a working surface on upgrade would be the same
// mistake in the other direction (AGENTS.md: a feature must never arrive — or leave — by upgrading).

/** Every connector this build carries. A name outside this set is ignored rather than refused: see `connectors()`. */
export const CONNECTORS = ["slack", "whatsapp"] as const;
export type Connector = (typeof CONNECTORS)[number];

/**
 * The default when `COMMUNICATIONS_CONNECTORS` is unset: Slack only.
 *
 * WhatsApp ships dark, as the second reason above describes: it is built and tested in code, but not yet proven on
 * a real WhatsApp Business account, so the launch hides it (decided). No install had a number connected
 * when the default changed, so nothing live leaves. An operator who wants it lists it: `slack,whatsapp`.
 */
const DEFAULT: readonly Connector[] = ["slack"];

/** The explicit way to say "no connectors here". A blank value cannot mean this — see `connectors()`. */
export const NO_CONNECTORS = "none";

/**
 * The connectors this instance may configure.
 *
 * Unknown names are ignored, the way `CODEFOX_SUITE` ignores them (`packages/shared/src/env/suite.ts`): a value
 * written for a build that carries a connector this one does not must not stop the box booting, and this is read on
 * a request path where throwing would take the page down rather than the feature.
 *
 * **Blank means unset, and "none" is how an operator says none.** That asymmetry is not a nicety: every Docker
 * install gets this variable through `compose.yml` as `${COMMUNICATIONS_CONNECTORS:-}`, so an operator who has
 * simply never heard of it hands the container an empty string. Reading that as "no connectors" would have turned
 * Slack off on the two installs already using it the moment they upgraded — the exact failure this flag's own
 * comment warns about, arriving from the other direction. An operator who means none says so.
 */
export function connectors(env: Record<string, string | undefined> = process.env): Set<Connector> {
  const raw = env.COMMUNICATIONS_CONNECTORS?.trim();
  if (!raw) return new Set(DEFAULT);
  if (raw.toLowerCase() === NO_CONNECTORS) return new Set();
  const known = new Set<string>(CONNECTORS);
  return new Set(
    raw.split(",").map((name) => name.trim().toLowerCase()).filter((name): name is Connector => known.has(name)),
  );
}

export function connectorEnabled(connector: Connector, env: Record<string, string | undefined> = process.env): boolean {
  return connectors(env).has(connector);
}

/** What a settings page and the MCP tools say about a connector the environment has not allowed. */
export const CONNECTOR_DISABLED_WORDS: Record<Connector, string> = {
  slack: "Slack is turned off in this instance's environment (COMMUNICATIONS_CONNECTORS).",
  whatsapp: "WhatsApp is turned off in this instance's environment (COMMUNICATIONS_CONNECTORS).",
};
