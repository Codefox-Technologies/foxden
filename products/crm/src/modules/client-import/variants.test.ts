import { mkdtemp, mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyPlan } from "./apply";
import { FakeFennec, readEachDocumentOnce, sha } from "./fake-fennec";
import { buildPlan, sourceKey } from "./plan";
import { renderPlanReport } from "./report";
import { variantKey } from "./rules";
import type { Plan, PlanFile } from "./types";

// Every document is read in its own worker thread (client-record/content.ts),
// about 150 ms each on a quiet machine and many times that under a full suite
// on a loaded one; a plan reads every file in the tree.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
// Each distinct document is read once for real, the repeats from memory (fake-fennec.ts).
let restoreReader: () => void;

/**
 * Variants as versions: files in one folder that differ only by
 * a version or export suffix are one document, oldest first by date modified,
 * and an exact duplicate is still skipped.
 */

describe("variantKey", () => {
  it.each(["deck-v2.pdf", "deck_v3.1.pdf", "deck-final.pdf", "deck-full.pdf", "deck-flattened.pdf", "deck-iccbak.pdf", "deck-locked.pdf", "deck (1).pdf", "deck copy.pdf", "deck-2026-10-05.pdf", "deck-20261005.pdf", "deck-v2-final.pdf", "Deck-Final.PDF"])(
    "%s is a variant of deck.pdf",
    (name) => expect(variantKey(name)).toBe("deck.pdf"),
  );

  it("keeps a leading date, a name that is only a suffix, and the extension", () => {
    expect(variantKey("2026-09-16-call-prep.md")).toBe("2026-09-16-call-prep.md");
    expect(variantKey("v2.pdf")).toBe("v2.pdf");
    expect(variantKey("deck-v2.docx")).toBe("deck.docx");
    expect(variantKey("deck-slack.pdf")).toBe("deck-slack.pdf");
  });
});

let dir: string;
let root: string;
const day = (d: number) => new Date(`2026-10-${String(d).padStart(2, "0")}T09:00:00Z`);
const put = async (rel: string, body: string, modified: number) => {
  const abs = path.join(root, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, body);
  await utimes(abs, day(modified), day(modified));
};

beforeAll(async () => {
  restoreReader = readEachDocumentOnce();
  dir = await mkdtemp(path.join(tmpdir(), "client-import-variants-"));
  root = path.join(dir, "clients");
  await put("acme/deck.pdf", "first cut of the deck\n", 1);
  await put("acme/deck-final.pdf", "the deck as approved\n", 3);
  await put("acme/deck-v2.pdf", "the deck after the call\n", 5);
  await put("acme/deck (1).pdf", "the deck after the call\n", 6); // the same bytes as deck-v2.pdf
  await put("acme/deck-v2.docx", "a Word copy, a different file\n", 5);
  await put("acme/notes.md", "# Notes\n\nNot a variant of anything.\n", 2);
});

afterAll(async () => {
  restoreReader();
  await rm(dir, { recursive: true, force: true });
});

const plan = (fennec: FakeFennec) => buildPlan([root], fennec, { now: new Date("2026-10-21T12:00:00Z") });
const acmeFiles = (p: Plan) => p.groups.find((g) => g.companyId === "cmp_acme")!.files;
const file = (p: Plan, name: string): PlanFile => acmeFiles(p).find((f) => f.path === name)!;
const acmeDocs = (fennec: FakeFennec) => fennec.docs.filter((d) => d.companyId === "cmp_acme");

describe("variants in a plan", () => {
  it("chains them oldest first by date modified, and still skips an exact duplicate", async () => {
    const p = await plan(new FakeFennec());
    expect(file(p, "deck.pdf")).toMatchObject({ action: "import", versionRank: 1 });
    expect(file(p, "deck.pdf").versionOf).toBeUndefined();
    expect(file(p, "deck.pdf").reason).toContain("the first of 3 versions");
    // deck-final.pdf was modified before deck-v2.pdf, so it is version 2 whatever its name says.
    expect(file(p, "deck-final.pdf")).toMatchObject({ action: "import", versionOf: "deck.pdf", versionRank: 2 });
    expect(file(p, "deck-v2.pdf")).toMatchObject({ action: "import", versionOf: "deck.pdf", versionRank: 3 });
    expect(file(p, "deck (1).pdf")).toMatchObject({ action: "skip", rule: "duplicate" });
    expect(file(p, "deck (1).pdf").reason).toContain("deck-v2.pdf");
    expect(file(p, "deck-v2.docx").versionOf).toBeUndefined();
    expect(file(p, "notes.md").versionOf).toBeUndefined();
    const report = renderPlanReport(p);
    expect(report).toContain("version 2 of `deck.pdf`");
    expect(report).toContain("2 files grouped as later versions of 1 document");
  });
});

describe("variants applied", () => {
  it("makes one document with the versions in order, adds nothing on a re-run, and takes a new variant as the next version", async () => {
    const fennec = new FakeFennec();
    const first = await plan(fennec);
    await applyPlan(first, fennec);
    const deck = acmeDocs(fennec).find((d) => d.source === sourceKey(root, "acme/deck.pdf"))!;
    expect(deck.versions.map((v) => v.sha256)).toEqual([sha("first cut of the deck\n"), sha("the deck as approved\n"), sha("the deck after the call\n")]);
    expect(acmeDocs(fennec).map((d) => path.posix.basename(String(d.source))).sort()).toEqual(["deck-v2.docx", "deck.pdf", "notes.md"]);

    const writes = fennec.writes().length;
    const again = await applyPlan(first, fennec);
    expect(fennec.writes().length).toBe(writes);
    expect(again.companies.find((c) => c.companyId === "cmp_acme")!.already.map((a) => a.path).sort()).toEqual(["deck-final.pdf", "deck-v2.docx", "deck-v2.pdf", "deck.pdf", "notes.md"]);

    // A plan made after the import finds every version on the record, and a new variant joins the same document.
    await put("acme/deck-v3.pdf", "the deck for the board\n", 7);
    try {
      const later = await plan(fennec);
      expect(file(later, "deck-final.pdf")).toMatchObject({ action: "skip", rule: "on-record" });
      expect(file(later, "deck-final.pdf").reason).toContain("version 2");
      expect(file(later, "deck-v3.pdf")).toMatchObject({ action: "import", versionOf: "deck.pdf", versionRank: 4 });
      await applyPlan(later, fennec);
      expect(deck.versions).toHaveLength(4);
      expect(acmeDocs(fennec)).toHaveLength(3);
    } finally {
      await rm(path.join(root, "acme/deck-v3.pdf"));
    }
  });

  it("splits a variant off when a person deletes its versionOf", async () => {
    const fennec = new FakeFennec();
    const p = await plan(fennec);
    delete file(p, "deck-v2.pdf").versionOf;
    await applyPlan(p, fennec);
    const bySource = (name: string) => acmeDocs(fennec).find((d) => d.source === sourceKey(root, `acme/${name}`));
    expect(bySource("deck.pdf")!.versions).toHaveLength(2);
    expect(bySource("deck-v2.pdf")!.versions).toHaveLength(1);
  });

  it("refuses a later version whose first version a person chose not to import", async () => {
    const fennec = new FakeFennec();
    const p = await plan(fennec);
    file(p, "deck.pdf").action = "skip";
    const result = await applyPlan(p, fennec);
    const acme = result.companies.find((c) => c.companyId === "cmp_acme")!;
    expect(acme.refused.map((r) => r.path).sort()).toEqual(["deck-final.pdf", "deck-v2.pdf"]);
    expect(acme.refused[0]!.why).toContain("delete versionOf");
    expect(fennec.calls.filter((c) => c.name === "add_document_version")).toEqual([]);
  });
});
