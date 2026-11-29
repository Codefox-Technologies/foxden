import { describe, expect, it } from "vitest";
import { APP_IDS } from "@codefox/shared/contracts/events.ts";
import { APP_ROLE_VOCABULARY } from "@codefox/shared/auth/grants.ts";
import { levelLabel, levelsLeastFirst } from "./access-words";

describe("levelLabel", () => {
  it("never calls anybody an admin inside a product", () => {
    for (const app of APP_IDS) {
      for (const role of APP_ROLE_VOCABULARY[app]) {
        expect(levelLabel(app, role), `${app}:${role}`).not.toMatch(/admin/i);
      }
    }
  });

  it("says what each level lets a person do", () => {
    expect(levelLabel("corsac", "admin")).toBe("Can manage");
    expect(levelLabel("corsac", "member")).toBe("Can use");
    expect(levelLabel("fennec", "manager")).toBe("Team lead");
  });

  it("keeps the console's own two words apart from a product's", () => {
    expect(levelLabel("management", "owner")).toBe("Owner");
    expect(levelLabel("management", "member")).toBe("View only");
  });

  it("shows a word it does not know as it is, capitalised, never as another level", () => {
    expect(levelLabel("fennec", "auditor")).toBe("Auditor");
  });
});

describe("levelsLeastFirst", () => {
  it("lists a product's levels from least to most, as the pickers draw them after No access", () => {
    expect(levelsLeastFirst("fennec").map((role) => levelLabel("fennec", role))).toEqual(["Can use", "Team lead", "Can manage"]);
    expect(levelsLeastFirst("corsac").map((role) => levelLabel("corsac", role))).toEqual(["Can use", "Can manage"]);
  });

  it("leaves the stored vocabulary as it is", () => {
    levelsLeastFirst("fennec");
    expect(APP_ROLE_VOCABULARY.fennec).toEqual(["admin", "manager", "member"]);
  });
});
