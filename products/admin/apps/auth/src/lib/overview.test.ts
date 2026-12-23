import { describe, expect, it } from "vitest";
import { besideSteps, nextStep, startSteps, type AttentionItem } from "./overview";

const NEW = { company: { name: "acme.com", domain: "acme.com" }, signIn: [], products: [], people: 1, invitations: 0, providers: [], needsAi: true, assistantConnected: false, mail: false };

describe("startSteps", () => {
  it("leads a new company from its name to its backups, in the order each step makes the next possible", () => {
    const steps = startSteps({ ...NEW, backupsLeave: false });
    expect(steps.map((step) => step.id)).toEqual(["company", "sign-in", "email", "products", "team", "ai", "backups", "assistant"]);
    expect(steps.some((step) => step.done)).toBe(false);
    expect(nextStep(steps)?.id).toBe("company");
    expect(steps.find((step) => step.id === "backups")?.href).toBe("/server/backups");
  });

  it("asks for backups only where Admin can see them, and is done with them once a copy leaves the server", () => {
    const backups = (backupsLeave?: boolean | null) => startSteps({ ...NEW, backupsLeave }).find((step) => step.id === "backups")?.done;
    expect(backups()).toBeUndefined();
    expect(backups(null)).toBeUndefined();
    expect(backups(true)).toBe(true);
  });
});

describe("besideSteps", () => {
  const item = (id: string, tone: AttentionItem["tone"]): AttentionItem => ({ id, tone, title: id, detail: "", href: "/", action: "" });
  const items = [item("product-fennec", "danger"), item("disk", "warning"), item("setup", "warning"), item("integrations", "warning"), item("sign-in", "danger"), item("backups-missing", "danger"), item("ai", "info")];
  const NOW = Date.parse("2026-12-23T12:00:00Z");
  const left = (backupsLeave: boolean | null, signIn: string[], hoursOld = 1) =>
    besideSteps(items, startSteps({ ...NEW, signIn, backupsLeave }), new Date(NOW - hoursOld * 3_600_000), NOW).map((i) => i.id);

  it("leaves to the checklist what it already asks for, and says what is really wrong", () => {
    expect(left(false, [])).toEqual(["product-fennec", "disk"]);
  });

  it("says it again once the step is done", () => {
    expect(left(true, ["Google"])).toEqual(["product-fennec", "disk", "sign-in"]);
  });

  it("says that a product has no backup from the second day, whatever steps are open", () => {
    expect(left(false, [], 48)).toEqual(["product-fennec", "disk", "backups-missing"]);
    expect(left(null, [], 48)).toEqual(["product-fennec", "disk", "backups-missing"]);
  });
});
