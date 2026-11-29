import { describe, expect, it } from "vitest";
import { connectorEnabled, connectors, CONNECTORS } from "@/lib/connectors";

/**
 * The flag in front of every connector's own configuration.
 *
 * The property that matters most is the first one: an unset value must keep Slack available, because Slack is live
 * on two installs and a flag that removed a working surface on upgrade is the same mistake as one that added it.
 */
describe("connectors", () => {
  it("defaults to Slack alone when unset: WhatsApp ships dark until it is proven on a real account", () => {
    expect([...connectors({})]).toEqual(["slack"]);
    expect(connectorEnabled("whatsapp", {})).toBe(false);
  });

  it("treats a blank value as unset, because every Docker install is handed one", () => {
    // compose.yml passes `${COMMUNICATIONS_CONNECTORS:-}`, so an operator who never heard of this variable gives
    // the container an empty string. Reading that as "none" would switch Slack off on the installs already using
    // it, the moment they upgraded.
    expect([...connectors({ COMMUNICATIONS_CONNECTORS: "" })]).toEqual(["slack"]);
    expect([...connectors({ COMMUNICATIONS_CONNECTORS: "   " })]).toEqual(["slack"]);
  });

  it("takes \"none\" as the explicit way to turn every connector off", () => {
    expect([...connectors({ COMMUNICATIONS_CONNECTORS: "none" })]).toEqual([]);
    expect([...connectors({ COMMUNICATIONS_CONNECTORS: " NONE " })]).toEqual([]);
    expect(connectorEnabled("slack", { COMMUNICATIONS_CONNECTORS: "none" })).toBe(false);
  });

  it("lets an operator who wants WhatsApp list it", () => {
    expect([...connectors({ COMMUNICATIONS_CONNECTORS: "slack,whatsapp" })].sort()).toEqual([...CONNECTORS].sort());
  });
});
