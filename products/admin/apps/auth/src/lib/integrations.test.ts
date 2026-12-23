import { describe, expect, it } from "vitest";
import { STEP_FACTS, type LinkEnd } from "@codefox/shared/contracts/config-state.ts";
import type { AppMirror } from "@/modules/mirror/service";
import { connectedPairs, filesKept, integrationHint, installedIntegrations, whatOthersAdd } from "./integrations";

const mirror = (app: string, links: LinkEnd[]) => ({ app, status: "ok", config: { items: [], links } }) as unknown as AppMirror;
const wired = (...ids: string[]) => ids.map((id) => ({ id, ready: true }));
const calls = (fact: LinkEnd[]) =>
  installedIntegrations(["cape", "fennec"], [mirror("cape", [...wired("cape->fennec"), ...fact]), mirror("fennec", wired("cape->fennec"))]).find((row) => row.id === "calls-crm")!;

describe("a step left in a product's own settings", () => {
  it("is said, with the page that does it, when Cape reports that its calls are not going to Fennec yet", () => {
    const row = calls([{ id: STEP_FACTS.capeCallsToFennec, ready: false }]);
    expect(row.state).toBe("step");
    expect(integrationHint(row, (app) => app)).toContain("Recording and AI");
    expect(row.stepAt).toMatchObject({ app: "cape", path: "/admin/recording" });
  });

  it("is not made up for a Cape that says it is done, or is from before it could say", () => {
    expect(calls([{ id: STEP_FACTS.capeCallsToFennec, ready: true }]).state).toBe("working");
    expect(calls([]).state).toBe("working");
  });

  it("stays, for Fennec's templates, until Fennec says they are chosen", () => {
    const paper = (fact: LinkEnd[]) => {
      const both = wired("fennec->corsac", "corsac->fennec", "corsac-activity->fennec");
      return installedIntegrations(["corsac", "fennec"], [mirror("fennec", [...both, ...fact]), mirror("corsac", both)]).find((row) => row.id === "signatures-crm")!.state;
    };
    expect(paper([])).toBe("step");
    expect(paper([{ id: STEP_FACTS.fennecPaperTemplates, ready: true }])).toBe("working");
  });
});

describe("the pairs on the Connections page", () => {
  const both = (app: string, ...ids: string[]) => mirror(app, wired(...ids));

  it("puts what two apps do together on one row, which works only when all of it does", () => {
    const links = ["corsac->library", "library->corsac", "corsac-webhook->library"];
    const items = installedIntegrations(["corsac", "library"], [both("corsac", ...links), both("library", ...links)]);
    const pairs = connectedPairs(items);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]!.items.map((item) => item.id).sort()).toEqual(["files-corsac", "signed-library"]);
    expect(pairs[0]!.state).toBe("off");
  });

  it("says once, apart, that files are kept in Documents when that works", () => {
    const items = installedIntegrations(["corsac", "library"], [both("corsac", "corsac-files->library"), both("library", "corsac-files->library")]);
    expect(filesKept(items)).toEqual(["corsac"]);
    expect(connectedPairs(items).flatMap((pair) => pair.items.map((item) => item.id))).toEqual(["signed-library"]);
  });

  it("names what a missing app would add only with apps that are here, and never for its files", () => {
    const adds = whatOthersAdd(["fennec", "management"]);
    expect(adds.find((one) => one.app === "cape")?.adds.map((one) => one.id)).toEqual(["calls-crm"]);
    expect(adds.some((one) => one.app === "fennec")).toBe(false);
    expect(adds.find((one) => one.app === "library")?.adds.map((one) => one.id)).toEqual(["client-spaces"]);
  });
});
