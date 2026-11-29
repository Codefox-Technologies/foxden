import { describe, expect, it } from "vitest";
import { activityDetails, activityIdentityIds, activityLabel, activityRawDetails } from "./activity-words";

describe("activityDetails", () => {
  const names = new Map([["idn_ada", "Ada Lovelace"]]);

  it("words a level as the level a person reads, never the stored role", () => {
    const lines = activityDetails(null, { identityId: "idn_ada", app: "corsac", role: "admin" }, { names });
    expect(lines).toEqual(["Person: Ada Lovelace", "Product: Corsac Sign", "Level: Can manage"]);
    expect(lines.join(" ")).not.toMatch(/admin|idn_/i);
  });

  it("words the console's own level in the console's words", () => {
    expect(activityDetails({ role: "member" }, { app: "management", role: "owner" })).toEqual(["Product: Admin", "Level: View only → Owner"]);
  });

  it("says somebody removed since, never their id", () => {
    expect(activityDetails(null, { identityId: "idn_gone" }, { names })).toEqual(["Person: a person no longer here"]);
  });

  it("says how the first owner came in, in words", () => {
    expect(activityDetails(null, { email: "a@b.co", via: "BOOTSTRAP_ADMIN_EMAIL" })).toEqual(["Email: a@b.co", "How: the first owner, set at install"]);
  });

  it("names products and sign-in providers", () => {
    expect(activityDetails(null, { apps: ["fennec", "recall"], provider: "google" })).toEqual(["Products: Fennec CRM, Arctic Meet", "Sign-in: Google"]);
  });

  it("keeps ids nobody reads off the line and in the raw details", () => {
    const after = { orgId: "org_1", keyId: "key_1", identityId: "idn_ada", label: "laptop" };
    expect(activityDetails(null, after, { names })).toEqual(["Person: Ada Lovelace", "Label: laptop"]);
    expect(activityRawDetails(null, after)).toEqual(["orgId: org_1", "keyId: key_1", "identityId: idn_ada"]);
    expect(activityIdentityIds(null, after)).toEqual(["idn_ada"]);
  });

  it("still shows a field it has no words for, under its name in words", () => {
    expect(activityDetails(null, { autoProvision: true })).toEqual(["Auto provision: yes"]);
  });

  it("leaves out a field sent back unchanged", () => {
    expect(activityDetails({ name: "A", domain: "x.co" }, { name: "B", domain: "x.co" })).toEqual(["Name: A → B"]);
  });

  it("words an invitation's products with the level each gives, never as data", () => {
    const lines = activityDetails(null, { email: "a@b.co", orgId: "org_home", apps: [{ app: "fennec", role: "member" }, { app: "corsac", role: "admin" }] });
    expect(lines).toEqual(["Email: a@b.co", "Fennec CRM: Can use, Corsac Sign: Can manage"]);
    expect(lines.join(" ")).not.toMatch(/[{}"]|member|admin/);
  });

  it("says what a replacing invitation means, and keeps its id for the details", () => {
    const after = { replacedBy: "inv_01kq3x9z8y7w6v5" };
    expect(activityDetails(null, after)).toEqual(["Replaced by a newer invitation"]);
    expect(activityRawDetails(null, after)).toEqual(["replacedBy: inv_01kq3x9z8y7w6v5"]);
  });

  it("says an instant in the page's date format, not as stored", () => {
    const [line] = activityDetails(null, { expiresAt: "2026-12-03T09:30:00.000Z" });
    expect(line).toMatch(/^Expires at: .*2026.* UTC$/);
    expect(line).not.toContain("T09:30");
  });

  it("leaves out a value it cannot name rather than printing it", () => {
    expect(activityDetails(null, { args: { deal: "x" }, label: "laptop" })).toEqual(["Label: laptop"]);
  });
});

describe("activityLabel", () => {
  it("words each product's own keys", () => {
    expect(activityLabel("form.create", "pampas")).toBe("Form created");
    expect(activityLabel("deal.stage_changed", "fennec")).toBe("Deal moved to another stage");
    expect(activityLabel("agent_handoff", "communications")).toBe("Conversation handed to a person");
    expect(activityLabel("page.trashed", "library")).toBe("Page moved to the bin");
    expect(activityLabel("api_key.minted_for_agent", "corsac")).toBe("API key made for an agent");
    expect(activityLabel("meeting.deleted", "recall")).toBe("Meeting deleted");
  });

  it("reads Admin's own keys as Admin's words", () => {
    expect(activityLabel("invitation.created")).toBe("Invitation created");
    expect(activityLabel("invitation.created", "management")).toBe("Invitation created");
  });

  it("reads a key nobody gave words as a sentence", () => {
    expect(activityLabel("widget.create", "fennec")).toBe("Widget created");
    expect(activityLabel("brain.load_started", "cape")).toBe("Brain load started");
    expect(activityLabel("call_details.viewed", "cape")).toBe("Call details viewed");
    for (const key of ["widget.create", "x.update", "some_thing"]) expect(activityLabel(key, "fennec")).not.toMatch(/[._{}]/);
  });
});
