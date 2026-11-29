import { describe, expect, it } from "vitest";
import { settingsMenu } from "./pages";

const connected = { manage: true, inAdmin: { people: "https://admin.acme.test/people", company: null }, serverUrl: "https://admin.acme.test/setup" };
const ids = (groups: ReturnType<typeof settingsMenu>) => groups.flatMap((g) => g.rows.map((r) => r.id));

describe("settingsMenu: rows that lead to Foxden Admin", () => {
  it("are drawn for the suite's Owner, who can open Admin", () => {
    expect(ids(settingsMenu({ ...connected, opensAdmin: true }))).toEqual(expect.arrayContaining(["people", "server"]));
  });

  it("are not drawn for a manager of Library who cannot open Admin: they ended at Admin's sign-in", () => {
    const rows = ids(settingsMenu({ ...connected, opensAdmin: false }));
    expect(rows).not.toContain("people");
    expect(rows).not.toContain("server");
    expect(rows).toEqual(expect.arrayContaining(["company", "brand", "connections"]));
  });

  it("change nothing for a Library running alone", () => {
    const alone = { manage: true, inAdmin: { people: null, company: null }, serverUrl: null };
    expect(ids(settingsMenu({ ...alone, opensAdmin: false }))).toEqual(ids(settingsMenu(alone)));
    expect(ids(settingsMenu(alone))).toEqual(expect.arrayContaining(["people", "email", "updates"]));
  });

  it("leaves out the pages it is told to hide (AI sessions while no AI can run)", () => {
    expect(ids(settingsMenu(connected))).toContain("ai-sessions");
    expect(ids(settingsMenu({ ...connected, hide: ["ai-sessions"] }))).not.toContain("ai-sessions");
  });
});
