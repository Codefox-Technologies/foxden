import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { connectionsCanSetUp, connectionsHref, setUpFirst, setUpLabel } from "./setup";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("a directory provider this server is not set up for (F30)", () => {
  it("leads to that provider's card on Server, Connections", () => {
    expect(connectionsHref("entra")).toBe("/server/connections#microsoft");
    expect(connectionsHref("google")).toBe("/server/connections#google");
    // The cards are there under those ids: a link to an anchor nobody draws lands at the top of the page.
    const connections = read("../server/connections/page.tsx");
    expect(connections).toContain('<Tile id="microsoft"');
    expect(connections).toContain('<Tile id="google"');
  });

  it("says it in one sentence and a button, with no command and no variable to copy", () => {
    for (const provider of ["entra", "google"] as const) {
      const words = `${setUpFirst(provider)} ${setUpLabel(provider)}`;
      expect(words).not.toMatch(/foxden |[A-Z]{3,}_[A-Z_]+|app registration|sign-in client/);
      expect(setUpFirst(provider).match(/\./g)).toHaveLength(2);
    }
    expect(setUpLabel("entra")).toBe("Set up Microsoft");
    expect(setUpLabel("google")).toBe("Set up Google");
  });

  it("is what the page draws: no box of text to copy is left on it", () => {
    const page = read("./page.tsx");
    expect(page).not.toContain("CopyField");
    expect(page).not.toContain("foxden suite set");
    expect(page).toContain("connectionsHref(provider)");
  });

  it("leads to Connections only when Connections draws the button that finishes it, so nobody is sent back", () => {
    const on = { state: "on", info: { ops: ["suite-set", "email-set"] } };
    expect(connectionsCanSetUp(true, on)).toBe(true);
    expect(connectionsCanSetUp(false, on)).toBe(false);
    expect(connectionsCanSetUp(true, { state: "on", info: { ops: ["email-set"] } })).toBe(false);
    expect(connectionsCanSetUp(true, { state: "off", info: null })).toBe(false);
    expect(connectionsCanSetUp(true, { state: "unreachable", info: null })).toBe(false);
    // Connections draws its Google and Microsoft buttons on the same operation.
    expect(read("../server/connections/page.tsx")).toContain('offers("suite-set")');
    for (const provider of ["entra", "google"] as const) {
      expect(setUpFirst(provider, false)).not.toMatch(/come back/);
      expect(setUpFirst(provider, false).match(/\./g)).toHaveLength(2);
    }
    expect(read("./page.tsx")).toContain(") : canSetUp ? (");
  });
});
