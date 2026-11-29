import { describe, expect, it } from "vitest";
import type { SetupChange } from "@/lib/setup/apply";
import { describeChange, foldAdded, type SetupDoc } from "./setup-words";

const now: SetupDoc = {
  spaceTypes: [{ key: "team", singular: "Team space", plural: "Team spaces", agents: "suggest" }],
  brand: { name: null, accent: null, paper: "A4", logo: null },
  notices: { digestHour: 8, timeZone: null, topics: { reply: { inbox: true, email: "digest" } } },
};
const then: SetupDoc = {
  spaceTypes: [
    { key: "team", singular: "Team space", plural: "RD Teams", agents: "write" },
    { key: "rd-matters", singular: "Matter", plural: "Matters" },
  ],
  brand: { name: null, accent: null, paper: "Letter", logo: null },
  notices: { digestHour: 9, timeZone: null, topics: { reply: { inbox: true, email: "off" } } },
};

describe("the setup preview in the screens' words (L17)", () => {
  it("names a type by its name and each field by its label, with what it is now and what the file makes it", () => {
    const line = describeChange({ part: "spaceTypes", key: "team", kind: "changed", detail: "plural, agents" }, now, then);
    expect(line.what).toBe("RD Teams");
    expect(line.diffs).toEqual([
      { label: "Several", from: "Team spaces", to: "RD Teams" },
      { label: "What AI may do", from: "Suggest", to: "Save at once" },
    ]);
    expect(line.note).toBeUndefined();
  });

  it("says the brand's paper and the digest's hour as the pages do", () => {
    expect(describeChange({ part: "brand", key: "brand", kind: "changed", detail: "paper" }, now, then).diffs).toEqual([{ label: "Paper", from: "A4", to: "US Letter" }]);
    expect(describeChange({ part: "notices", key: "notices", kind: "changed", detail: "digestHour, reply" }, now, then).diffs).toEqual([
      { label: "Digest goes at", from: "08:00", to: "09:00" },
      { label: "Replies", from: "In the inbox, email in the digest", to: "In the inbox, email off" },
    ]);
  });

  it("counts a new row once: what the run set on the row it added folds into its Added line", () => {
    const changes: SetupChange[] = [
      { part: "spaceTypes", key: "team", kind: "changed", detail: "plural" },
      { part: "spaceTypes", key: "rd-matters", kind: "added" },
      { part: "spaceTypes", key: "rd-matters", kind: "changed", detail: "instructions" },
      { part: "brand", key: "brand", kind: "changed", detail: "paper" },
    ];
    expect(foldAdded(changes)).toEqual([changes[0], changes[1], changes[3]]);
    expect(describeChange(changes[1]!, now, then).what).toBe("Matters");
  });

  it("keeps a refusal's own sentence, and a row it cannot name by its key", () => {
    const kept = describeChange({ part: "spaces", key: "gone", kind: "kept", detail: "There is no space type x here, so the space was not made." }, now, then);
    expect(kept).toMatchObject({ what: "gone", diffs: [], note: "There is no space type x here, so the space was not made." });
  });

  it("names a part of the brain, and says switching it as a switch", () => {
    const line = describeChange({ part: "brain", key: "listen", kind: "changed", detail: "on, cap" }, now, then, { listen: "Call notes" });
    expect(line).toMatchObject({ what: "Call notes", diffs: [{ label: "On for the company", from: "Off", to: "On" }], note: "Also changes: steps a run may take." });
  });
});
