import { describe, expect, test } from "bun:test";
import { exampleForSelection, nameTheServer } from "../../src/commands/init/apply.ts";
import { STEPS as ALL } from "../../src/commands/init/steps.ts";

const STEPS = [...ALL];

const domainTitle = (steps: typeof STEPS) => steps.find((s) => s.id === "domain")!.title;

describe("the domain question's example follows the selection", () => {
  test("Arctic alone keeps the one name it answers on", () => {
    expect(domainTitle(exampleForSelection(STEPS, ["recall"]))).toContain("e.g. meet.yourcompany.com");
  });

  test("a suite install asks for the company's domain and names a product under it", () => {
    const title = domainTitle(exampleForSelection(STEPS, ["library", "management"]));
    expect(title).toContain("e.g. yourcompany.com");
    expect(title).toContain("library.yourcompany.com");
    expect(title).not.toContain("meet.");
  });

  test("the server's address still lands in either wording", () => {
    const steps = nameTheServer(exampleForSelection(STEPS, ["library", "management"]), "root@203.0.113.7:22");
    expect(domainTitle(steps)).toEndWith("its DNS must point at 203.0.113.7");
    expect(domainTitle(nameTheServer(STEPS, "root@203.0.113.7"))).toEndWith("its DNS must point at 203.0.113.7");
  });
});
