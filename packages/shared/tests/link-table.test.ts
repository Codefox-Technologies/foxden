import { describe, expect, it } from "vitest";
import { PRODUCT_LINKS, linksByScheme } from "../src/env/links.ts";
import { SUITE_LINKS } from "../src/env/suite.ts";

// SUITE_LINKS as it stood before it became a view over the one table (recorded from that code).
const feed = (app: string, suffix: string) => ({
  purpose: `feed:${app}`,
  apps: [app, "management"],
  legacy: { [app]: "CODEFOX_AUTH_FEED_SECRET", management: `FEED_SECRET_${suffix}` },
});
const bug = (app: string) => ({
  purpose: "bug-intake",
  apps: [app, "pulse"],
  legacy: { [app]: "PULSE_BUG_INTAKE_SECRET", pulse: "BUG_INTAKE_SECRET" },
});
const BEFORE = [
  feed("recall", "RECALL"),
  feed("fennec", "FENNEC"),
  feed("corsac", "CORSAC"),
  feed("pampas", "PAMPAS"),
  feed("pulse", "PULSE"),
  feed("communications", "COMMUNICATIONS"),
  feed("cape", "CAPE"),
  feed("library", "LIBRARY"),
  ...["recall", "fennec", "corsac", "pampas", "management", "library"].map(bug),
  // Added with the library file store.
  ...["fennec", "corsac", "pampas", "communications"].map((app) => ({
    purpose: `files:${app}`,
    apps: [app, "library"],
    legacy: { [app]: "LIBRARY_FILES_SECRET", library: `FILES_SECRET_${app.toUpperCase()}` },
  })),
  // Added: Admin, for the gateway's files (suite_files).
  { purpose: "files:management", apps: ["management", "library"], legacy: { management: "LIBRARY_FILES_SECRET", library: "FILES_SECRET_MANAGEMENT" } },
  { purpose: "handoff:fennec-pulse", apps: ["fennec", "pulse"], legacy: { fennec: "PULSE_HANDOFF_SECRET", pulse: "FENNEC_HANDOFF_SECRET" } },
  { purpose: "webhook:recall-fennec", apps: ["recall", "fennec"], legacy: { recall: "CRM_WEBHOOK_SECRET", fennec: "ARCTIC_WEBHOOK_SECRET" } },
  { purpose: "events:corsac-fennec", apps: ["corsac", "fennec"], legacy: { corsac: "CODEFOX_EVENT_SECRET", fennec: "CORSAC_WEBHOOK_SECRET" } },
  { purpose: "website:pampas-fennec", apps: ["pampas", "fennec"], legacy: { fennec: "WEBSITE_WEBHOOK_SECRET" } },
];

describe("the link table", () => {
  it("SUITE_LINKS is a view over it and equals what it was before the table", () => {
    expect(JSON.parse(JSON.stringify(SUITE_LINKS))).toEqual(BEFORE);
  });

  it("has unique ids, two different products per row, and keys only for those two", () => {
    expect(new Set(PRODUCT_LINKS.map((l) => l.id)).size).toBe(PRODUCT_LINKS.length);
    for (const l of PRODUCT_LINKS) {
      expect(l.from).not.toBe(l.to);
      for (const id of Object.keys(l.keys)) expect([l.from, l.to]).toContain(id);
    }
  });

  it("marks each link with the scheme that mints it, and no row has both", () => {
    expect(linksByScheme("box-key-file").map((l) => l.id)).toEqual([
      "arctic->fennec",
      "corsac->fennec",
      "cape->fennec",
      "fennec->corsac",
      "corsac-activity->fennec",
      "arctic->library",
      "library->cape",
      "corsac-files->library",
      "pampas-files->library",
      "communications-files->library",
      "fennec-files->library",
      "management-files->library",
      // Added (H15): the Library and Fennec pair, which init did not write before.
      "fennec->library",
      // Added: website leads, so a fresh install needs no pasted secret.
      "pampas->fennec",
      // Added (SIGN-61): the Library and Corsac pair, which init did not write before.
      "corsac->library",
      // Added (FNC-550): Culpeo and Fennec know each other's people.
      "communications->fennec",
      // Added: Library's key for Corsac, a Vulpes Library agent there.
      "library->corsac",
      // Added: Corsac's webhook to Library, so a room's signed document opens it at once.
      "corsac-webhook->library",
    ]);
    expect(linksByScheme("box-key-file").length + linksByScheme("codefox-box-key").length).toBe(PRODUCT_LINKS.length);
  });
});
