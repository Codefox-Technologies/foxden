import { describe, expect, it } from "vitest";
import { adminOwnUpdates } from "./updater";

const base = { canWrite: true, paired: false, known: false, name: "Admin" } as const;

describe("adminOwnUpdates (FL-56)", () => {
  it("never draws the suite's panel on an installer-set-up box, where the app holds no updater secret", () => {
    for (const control of ["on", "off", "unreachable"] as const) {
      expect(adminOwnUpdates({ ...base, control }).panel).toBe(false);
    }
  });

  it("draws the panel only for an Admin paired by hand on a server without the control service", () => {
    expect(adminOwnUpdates({ ...base, control: "off", paired: true })).toEqual({ panel: true, note: null });
    expect(adminOwnUpdates({ ...base, control: "unreachable", paired: true }).panel).toBe(true);
    expect(adminOwnUpdates({ ...base, control: "on", paired: true }).panel).toBe(false);
    expect(adminOwnUpdates({ ...base, control: "off", paired: true, canWrite: false }).panel).toBe(false);
  });

  it("says the server's updater updates Admin, and owns the automatic switch, with no command and no claim of no updater", () => {
    const { note } = adminOwnUpdates({ ...base, control: "off" });
    expect(note).toContain("This server's updater updates Admin");
    expect(note).toContain("installs new versions by itself is the server's setting");
    expect(note).not.toMatch(/no updater|foxden |run /i);
  });

  it("says nothing when the server answered for Admin, or to someone who cannot act", () => {
    expect(adminOwnUpdates({ ...base, control: "on", known: true }).note).toBeNull();
    expect(adminOwnUpdates({ ...base, control: "off", canWrite: false }).note).toBeNull();
  });

  it("names an unreachable server and an unanswered read as such", () => {
    expect(adminOwnUpdates({ ...base, control: "unreachable" }).note).toContain("not answering");
    expect(adminOwnUpdates({ ...base, control: "on" }).note).toContain("did not say");
  });
});
